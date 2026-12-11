from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
from urllib.parse import parse_qs, urlencode, urljoin, urlparse, urlunparse

from bs4 import BeautifulSoup, Tag

from models.lead import Lead
from scrapers.base import PortalInmobiliarioScraper
from utils.logger import get_logger
from utils.normalizer import is_valid_lead_status, normalize_project_status

logger = get_logger("scrapers.drlistings")


class DRListingsScraper(PortalInmobiliarioScraper):
    """Scraper para proyectos inmobiliarios en DRListings (https://www.drlistings.com/es/proyectos/)."""

    def _extract_first_text(self, soup_or_tag: BeautifulSoup | Tag, selector: str) -> str:
        if not selector:
            return ""
        for single_sel in (s.strip() for s in selector.split(",") if s.strip()):
            el = soup_or_tag.select_one(single_sel)
            if el:
                text = " ".join(el.get_text(" ", strip=True).split())
                if text:
                    return text
        return ""

    def _extract_first_href(self, tag: Tag, selector: str) -> str:
        for single_sel in (s.strip() for s in selector.split(",") if s.strip()):
            el = tag.select_one(single_sel)
            if el and el.get("href"):
                return urljoin(self.base_url, str(el.get("href")).strip())
        if tag.name == "a" and tag.get("href"):
            return urljoin(self.base_url, str(tag.get("href")).strip())
        fallback_link = tag.select_one("a[href]")
        if fallback_link and fallback_link.get("href"):
            return urljoin(self.base_url, str(fallback_link.get("href")).strip())
        return ""

    def _build_page_url(self, page_number: int) -> str:
        """Construye URL con parámetro de paginación configurado en config.yaml."""
        if page_number <= 1:
            return self.start_url
        page_param = self.portal_config.get("pagination", {}).get("page_param", "page")
        parsed = urlparse(self.start_url)
        query = parse_qs(parsed.query)
        query[page_param] = [str(page_number)]
        new_query = urlencode(query, doseq=True)
        return urlunparse(parsed._replace(query=new_query))

    def _perform_infinite_scroll_if_needed(self) -> None:
        """Ejecuta scroll progresivo si el listado carga tarjetas dinámicamente."""
        pag_cfg = self.portal_config.get("pagination", {})
        if not pag_cfg.get("enable_infinite_scroll", False) or self._page is None:
            return
        max_scrolls = int(pag_cfg.get("max_scroll_attempts", 3))
        pause_ms = int(pag_cfg.get("scroll_pause_ms", 1500))
        prev_height = 0
        for _ in range(max_scrolls):
            curr_height = self._page.evaluate("document.body.scrollHeight")
            if curr_height == prev_height:
                break
            prev_height = curr_height
            self._page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
            self._page.wait_for_timeout(pause_ms)

    def get_project_list_urls(self, max_pages: Optional[int] = None) -> list[str]:
        """Detecta URLs de paginación siguiendo botón 'siguiente' o fallback ?page=N."""
        configured_max = int(self.global_config.get("app", {}).get("max_pages_per_portal", 10))
        limit = min(max_pages, configured_max) if max_pages is not None else configured_max

        discovered_urls: list[str] = [self.start_url]
        next_selector = self.portal_config.get("pagination", {}).get("next_button_selector", "")
        current_url = self.start_url

        for page_num in range(2, limit + 1):
            try:
                html = self.fetch_html(current_url, wait_selector=self.selectors.get("project_card"))
                self._perform_infinite_scroll_if_needed()
                soup = BeautifulSoup(html, "html.parser")
                next_href = ""
                if next_selector:
                    for single_sel in (s.strip() for s in next_selector.split(",") if s.strip()):
                        try:
                            el = soup.select_one(single_sel)
                        except Exception:
                            el = None
                        if el and el.get("href"):
                            next_href = urljoin(self.base_url, str(el.get("href")).strip())
                            break

                if next_href and next_href not in discovered_urls:
                    discovered_urls.append(next_href)
                    current_url = next_href
                else:
                    # Fallback estructurado por parámetro ?page=N solo si hay contenido en la página actual
                    cards_present = bool(soup.select(self.selectors.get("project_card", ".project-card")))
                    if not cards_present:
                        break
                    candidate = self._build_page_url(page_num)
                    if candidate in discovered_urls:
                        break
                    # Comprobar rápidamente si el parámetro devuelve tarjetas distintas
                    next_html = self.fetch_html(candidate, wait_selector=self.selectors.get("project_card"))
                    next_soup = BeautifulSoup(next_html, "html.parser")
                    if next_soup.select(self.selectors.get("project_card", ".project-card")):
                        discovered_urls.append(candidate)
                        current_url = candidate
                    else:
                        break
            except Exception as exc:
                logger.warning("[%s] Fin de paginación en página %d (%s)", self.fuente, page_num, exc)
                break

        logger.info("[%s] Páginas de listado detectadas: %d", self.fuente, len(discovered_urls))
        return discovered_urls

    def parse_project_card(self, html: str) -> list[dict[str, Any]]:
        """Extrae datos preliminares de cada tarjeta de proyecto en el HTML del listado."""
        soup = BeautifulSoup(html, "html.parser")
        card_selector = self.selectors.get("project_card", ".project-card")
        elements = soup.select(card_selector)
        cards: list[dict[str, Any]] = []

        for el in elements:
            try:
                title = self._extract_first_text(el, self.selectors.get("card_title", "h2, h3"))
                url = self._extract_first_href(el, self.selectors.get("card_link", "a[href]"))
                if not title or not url:
                    continue

                raw_status = self._extract_first_text(el, self.selectors.get("card_status", ".status"))
                location = self._extract_first_text(el, self.selectors.get("card_location", ".location"))
                price = self._extract_first_text(el, self.selectors.get("card_price", ".price"))
                developer = self._extract_first_text(el, self.selectors.get("card_developer", ".developer"))
                delivery = self._extract_first_text(el, self.selectors.get("card_delivery", ".delivery"))

                cards.append(
                    {
                        "proyecto": title,
                        "url_proyecto": url,
                        "estado_raw": raw_status,
                        "ubicacion": location,
                        "precio_desde": price,
                        "constructora": developer,
                        "fecha_entrega": delivery,
                    }
                )
            except Exception as exc:
                logger.debug("[%s] Error parseando tarjeta individual: %s", self.fuente, exc)

        return cards

    def parse_project_detail(
        self,
        url: str,
        preliminary_data: Optional[dict[str, Any]] = None,
    ) -> Optional[Lead]:
        """Extrae detalle completo del proyecto y filtra por estados válidos de obra."""
        pre = preliminary_data or {}
        html = self.fetch_html(url, wait_selector=self.selectors.get("detail_title", "h1"))
        soup = BeautifulSoup(html, "html.parser")

        proyecto = (
            self._extract_first_text(soup, self.selectors.get("detail_title", "h1"))
            or str(pre.get("proyecto") or "").strip()
        )
        if not proyecto:
            return None

        raw_status = (
            self._extract_first_text(soup, self.selectors.get("detail_status", ".project-status"))
            or str(pre.get("estado_raw") or "").strip()
        )

        # Si el badge de estado no fue explícito, inferir desde descripción controlada
        if not raw_status:
            desc_text = self._extract_first_text(soup, self.selectors.get("detail_description", "main p"))
            raw_status = desc_text

        estado_normalizado = normalize_project_status(raw_status)
        if not is_valid_lead_status(estado_normalizado, self.valid_statuses):
            logger.debug(
                "[%s] Proyecto '%s' descartado por estado '%s' (raw='%s')",
                self.fuente,
                proyecto,
                estado_normalizado,
                raw_status[:60],
            )
            return None

        ubicacion = (
            self._extract_first_text(soup, self.selectors.get("detail_location", ".project-location"))
            or str(pre.get("ubicacion") or "").strip()
            or "Pendiente verificar"
        )
        precio_desde = (
            self._extract_first_text(soup, self.selectors.get("detail_price", ".project-price"))
            or str(pre.get("precio_desde") or "").strip()
            or "No especificado"
        )
        constructora = (
            self._extract_first_text(soup, self.selectors.get("detail_developer", ".developer-name"))
            or str(pre.get("constructora") or "").strip()
            or "Pendiente verificar"
        )
        fecha_entrega = (
            self._extract_first_text(soup, self.selectors.get("detail_delivery", ".delivery-date"))
            or str(pre.get("fecha_entrega") or "").strip()
            or "No especificada"
        )

        return Lead(
            proyecto=proyecto,
            ubicacion=ubicacion,
            estado_obra=estado_normalizado,
            fecha_entrega=fecha_entrega,
            precio_desde=precio_desde,
            constructora=constructora,
            url_proyecto=url,
            fuente=self.fuente,
            fecha_extraccion=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        )
