from __future__ import annotations

import random
import time
from abc import ABC, abstractmethod
from typing import Any, Callable, Optional
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

from playwright.sync_api import Browser, BrowserContext, Page, TimeoutError as PlaywrightTimeoutError, sync_playwright
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from models.lead import Lead
from utils.logger import get_logger

logger = get_logger("scrapers.base")


class TransientScrapeError(Exception):
    """Error transitorio (timeout, red o bloqueo temporal) candidato a reintento."""


class RobotsTxtGuard:
    """Verifica y cachea políticas de robots.txt por dominio."""

    def __init__(self, enabled: bool = True, user_agent: str = "*") -> None:
        self.enabled = enabled
        self.user_agent = user_agent
        self._parsers: dict[str, Optional[RobotFileParser]] = {}

    def can_fetch(self, url: str) -> bool:
        """Devuelve True si robots.txt permite consultar la URL (o si no existe robots.txt)."""
        if not self.enabled:
            return True

        parsed = urlparse(url)
        domain_root = f"{parsed.scheme}://{parsed.netloc}"
        if domain_root not in self._parsers:
            robots_url = urljoin(domain_root, "/robots.txt")
            rp = RobotFileParser()
            rp.set_url(robots_url)
            try:
                rp.read()
                self._parsers[domain_root] = rp
            except Exception as exc:
                logger.debug("No se pudo leer robots.txt en %s (%s). Continuando con cautela.", robots_url, exc)
                self._parsers[domain_root] = None

        parser = self._parsers[domain_root]
        if parser is None:
            return True

        allowed = parser.can_fetch(self.user_agent, url)
        if not allowed:
            logger.warning("URL bloqueada por robots.txt: %s", url)
        return allowed


class PortalInmobiliarioScraper(ABC):
    """Clase base abstracta y extensible para scrapers de portales y fiduciarias en RD."""

    def __init__(
        self,
        portal_config: dict[str, Any],
        global_config: dict[str, Any],
        dry_run: bool = False,
        skip_urls: Optional[set[str]] = None,
        on_lead_extracted: Optional[Callable[[Lead], None]] = None,
    ) -> None:
        self.portal_config = portal_config
        self.global_config = global_config
        self.dry_run = dry_run
        self.skip_urls = skip_urls or set()
        self.on_lead_extracted = on_lead_extracted

        self.fuente: str = portal_config.get("fuente", self.__class__.__name__)
        self.base_url: str = portal_config["base_url"]
        self.start_url: str = portal_config["start_url"]
        self.selectors: dict[str, str] = portal_config.get("selectors", {})
        self.valid_statuses: list[str] = global_config.get(
            "estados_validos",
            ["En construcción", "En planos", "Pre-Construcción", "Pre-venta"],
        )

        rate_cfg = global_config.get("rate_limiting", {})
        self.min_delay: float = max(1.5, float(rate_cfg.get("min_delay_seconds", 1.8)))
        self.max_delay: float = max(self.min_delay, float(rate_cfg.get("max_delay_seconds", 3.5)))
        self.timeout_ms: int = int(rate_cfg.get("timeout_ms", 30000))
        self.user_agents: list[str] = rate_cfg.get("user_agents") or [
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ]
        self.robots_guard = RobotsTxtGuard(
            enabled=bool(rate_cfg.get("respect_robots_txt", True)),
            user_agent="LeadsRD-Bot",
        )

        browser_cfg = global_config.get("browser", {})
        self.headless: bool = bool(browser_cfg.get("headless", True))
        self.locale: str = str(browser_cfg.get("locale", "es-DO"))
        self.timezone_id: str = str(browser_cfg.get("timezone_id", "America/Santo_Domingo"))
        self.viewport = {
            "width": int(browser_cfg.get("viewport_width", 1366)),
            "height": int(browser_cfg.get("viewport_height", 768)),
        }

        self._playwright = None
        self._browser: Optional[Browser] = None
        self._context: Optional[BrowserContext] = None
        self._page: Optional[Page] = None

    def _random_delay(self) -> None:
        """Pausa ética aleatoria entre requests para evitar sobrecargar el sitio."""
        delay = random.uniform(self.min_delay, self.max_delay)
        logger.debug("[%s] Esperando %.2fs antes de la siguiente solicitud.", self.fuente, delay)
        time.sleep(delay)

    def _open_browser(self) -> Page:
        """Inicializa Chromium con Playwright y User-Agent realista."""
        if self._page is not None:
            return self._page

        self._playwright = sync_playwright().start()
        self._browser = self._playwright.chromium.launch(headless=self.headless)
        self._context = self._browser.new_context(
            user_agent=random.choice(self.user_agents),
            locale=self.locale,
            timezone_id=self.timezone_id,
            viewport=self.viewport,
        )
        self._page = self._context.new_page()
        self._page.set_default_timeout(self.timeout_ms)
        return self._page

    def _close_browser(self) -> None:
        """Cierra de manera segura todos los recursos de Playwright."""
        for resource, closer in (
            (self._page, "close"),
            (self._context, "close"),
            (self._browser, "close"),
            (self._playwright, "stop"),
        ):
            if resource is not None:
                try:
                    getattr(resource, closer)()
                except Exception:
                    pass
        self._page = None
        self._context = None
        self._browser = None
        self._playwright = None

    @retry(
        reraise=True,
        stop=stop_after_attempt(3),
        wait=wait_exponential(multiplier=1.5, min=2, max=12),
        retry=retry_if_exception_type(TransientScrapeError),
    )
    def fetch_html(self, url: str, wait_selector: Optional[str] = None) -> str:
        """Navega a una URL respetando robots.txt, con reintentos y backoff exponencial."""
        if not self.robots_guard.can_fetch(url):
            raise PermissionError(f"Acceso denegado por robots.txt: {url}")

        page = self._open_browser()
        self._random_delay()

        try:
            response = page.goto(url, wait_until="domcontentloaded", timeout=self.timeout_ms)
            if response is not None and response.status >= 500:
                raise TransientScrapeError(f"HTTP {response.status} en {url}")
            if wait_selector:
                try:
                    page.wait_for_selector(wait_selector, timeout=min(6000, self.timeout_ms))
                except PlaywrightTimeoutError:
                    logger.debug("[%s] Selector '%s' no apareció rápidamente en %s", self.fuente, wait_selector, url)
            return page.content()
        except PlaywrightTimeoutError as exc:
            raise TransientScrapeError(f"Timeout cargando {url}: {exc}") from exc
        except Exception as exc:
            if "ERR_" in str(exc) or "Timeout" in str(exc):
                raise TransientScrapeError(f"Error de red en {url}: {exc}") from exc
            raise

    @abstractmethod
    def get_project_list_urls(self, max_pages: Optional[int] = None) -> list[str]:
        """Devuelve las URLs de listado / paginación a rastrear."""

    @abstractmethod
    def parse_project_card(self, html: str) -> list[dict[str, Any]]:
        """Extrae tarjetas preliminares de proyectos desde el HTML de un listado."""

    @abstractmethod
    def parse_project_detail(self, url: str, preliminary_data: Optional[dict[str, Any]] = None) -> Optional[Lead]:
        """Visita o completa el detalle de un proyecto y construye un Lead validado."""

    def scrape(
        self,
        max_pages: Optional[int] = None,
        max_projects: Optional[int] = None,
    ) -> list[Lead]:
        """Ejecuta el ciclo completo de scraping con manejo granular de errores."""
        logger.info("[%s] Iniciando extracción (dry_run=%s, max_pages=%s, max_projects=%s)", self.fuente, self.dry_run, max_pages, max_projects)
        leads: list[Lead] = []

        if self.dry_run:
            logger.info("[%s] Modo --dry-run activo: verificando acceso inicial sin extracción masiva.", self.fuente)
            return self._run_dry_check()

        try:
            list_urls = self.get_project_list_urls(max_pages=max_pages)
            seen_detail_urls: set[str] = set()

            for page_idx, list_url in enumerate(list_urls, start=1):
                if max_projects is not None and len(leads) >= max_projects:
                    break
                try:
                    logger.info("[%s] Procesando página de listado %d/%d: %s", self.fuente, page_idx, len(list_urls), list_url)
                    html = self.fetch_html(list_url, wait_selector=self.selectors.get("project_card"))
                    cards = self.parse_project_card(html)
                    logger.info("[%s] Tarjetas detectadas en página %d: %d", self.fuente, page_idx, len(cards))

                    for card_idx, card in enumerate(cards, start=1):
                        if max_projects is not None and len(leads) >= max_projects:
                            break
                        detail_url = str(card.get("url_proyecto") or "").strip()
                        if not detail_url:
                            continue
                        if detail_url in seen_detail_urls or detail_url in self.skip_urls:
                            logger.debug("[%s] URL omitida (duplicada o en checkpoint): %s", self.fuente, detail_url)
                            continue
                        seen_detail_urls.add(detail_url)

                        try:
                            lead = self.parse_project_detail(detail_url, preliminary_data=card)
                            if lead is not None:
                                leads.append(lead)
                                if self.on_lead_extracted is not None:
                                    self.on_lead_extracted(lead)
                        except Exception as card_exc:
                            logger.error(
                                "[%s] Error procesando tarjeta #%d (%s): %s",
                                self.fuente,
                                card_idx,
                                detail_url,
                                card_exc,
                            )
                except Exception as page_exc:
                    logger.error("[%s] Error procesando página %s: %s", self.fuente, list_url, page_exc)
        finally:
            self._close_browser()

        logger.info("[%s] Extracción finalizada. Total leads válidos: %d", self.fuente, len(leads))
        return leads

    def _run_dry_check(self) -> list[Lead]:
        """Prueba conectividad y parsing de la primera página en modo --dry-run."""
        try:
            html = self.fetch_html(self.start_url, wait_selector=self.selectors.get("project_card"))
            cards = self.parse_project_card(html)
            logger.info("[%s] Dry-run OK: %d tarjetas encontradas en %s", self.fuente, len(cards), self.start_url)
        except Exception as exc:
            logger.warning("[%s] Dry-run detectó incidencia en %s: %s", self.fuente, self.start_url, exc)
        finally:
            self._close_browser()
        return []
