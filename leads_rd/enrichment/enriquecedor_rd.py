from __future__ import annotations

import csv
import random
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote_plus

from bs4 import BeautifulSoup
from playwright.sync_api import Browser, BrowserContext, Page, sync_playwright
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from models.lead import ConfianzaEnriquecimiento, EnrichmentResult, Lead
from utils.logger import get_logger
from utils.normalizer import (
    extract_rd_phones,
    extract_rnc_candidates,
    format_company_title_case,
    normalize_company_name,
    strip_accents,
)

logger = get_logger("enrichment")


class SearchBlockedError(Exception):
    """Error transitorio cuando el buscador limita o retrasa respuestas."""


class EnriquecedorEmpresaRD:
    """Enriquece constructoras/promotoras de RD con RNC y teléfono comercial verificado."""

    def __init__(
        self,
        known_companies_csv: str | Path,
        global_config: dict[str, Any],
        dry_run: bool = False,
    ) -> None:
        self.csv_path = Path(known_companies_csv)
        self.global_config = global_config
        self.dry_run = dry_run
        self.enrichment_cfg: dict[str, Any] = global_config.get("enrichment", {})
        self.rate_cfg: dict[str, Any] = global_config.get("rate_limiting", {})
        self.browser_cfg: dict[str, Any] = global_config.get("browser", {})

        self._known_companies: dict[str, dict[str, str]] = {}
        self._runtime_cache: dict[str, EnrichmentResult] = {}
        self._playwright = None
        self._browser: Optional[Browser] = None
        self._context: Optional[BrowserContext] = None
        self._page: Optional[Page] = None

        self._load_known_companies()

    def _load_known_companies(self) -> None:
        """Carga el catálogo local editable data/constructoras_conocidas_rd.csv."""
        self.csv_path.parent.mkdir(parents=True, exist_ok=True)
        if not self.csv_path.exists():
            with self.csv_path.open("w", encoding="utf-8-sig", newline="") as fh:
                writer = csv.writer(fh)
                writer.writerow(
                    [
                        "nombre_normalizado",
                        "nombre_original",
                        "rnc",
                        "telefono",
                        "fuente",
                        "fecha_actualizacion",
                        "confianza",
                    ]
                )
            return

        with self.csv_path.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                raw_norm = (row.get("nombre_normalizado") or "").strip()
                raw_orig = (row.get("nombre_original") or "").strip()
                key = raw_norm or normalize_company_name(raw_orig)
                if not key:
                    continue
                self._known_companies[key] = {k: (v or "").strip() for k, v in row.items()}

        logger.info("Catálogo local cargado: %d constructoras en %s", len(self._known_companies), self.csv_path)

    def _open_browser(self) -> Page:
        if self._page is not None:
            return self._page
        self._playwright = sync_playwright().start()
        self._browser = self._playwright.chromium.launch(headless=bool(self.browser_cfg.get("headless", True)))
        user_agents = self.rate_cfg.get("user_agents") or [
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ]
        self._context = self._browser.new_context(
            user_agent=random.choice(user_agents),
            locale=str(self.browser_cfg.get("locale", "es-DO")),
            timezone_id=str(self.browser_cfg.get("timezone_id", "America/Santo_Domingo")),
        )
        self._page = self._context.new_page()
        self._page.set_default_timeout(int(self.rate_cfg.get("timeout_ms", 30000)))
        return self._page

    def close(self) -> None:
        """Libera el navegador de enriquecimiento si fue abierto."""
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

    def _delay(self) -> None:
        min_d = max(1.5, float(self.rate_cfg.get("min_delay_seconds", 1.8)))
        max_d = max(min_d, float(self.rate_cfg.get("max_delay_seconds", 3.5)))
        time.sleep(random.uniform(min_d, max_d))

    @staticmethod
    def extract_rnc_candidates(text: str) -> list[str]:
        """Extrae candidatos de RNC dominicano (9 u 11 dígitos) formateados de forma limpia."""
        return extract_rnc_candidates(text)

    @staticmethod
    def extract_rd_phones(text: str) -> list[str]:
        """Extrae y normaliza teléfonos dominicanos (809/829/849-xxx-xxxx)."""
        return extract_rd_phones(text)

    @staticmethod
    def _company_mentioned_in_snippet(company_norm: str, snippet_text: str) -> bool:
        """Verifica si los tokens relevantes de la constructora aparecen en el resultado."""
        if not company_norm:
            return False
        snippet_norm = strip_accents(snippet_text).lower()
        tokens = [t for t in company_norm.split() if len(t) >= 3]
        if not tokens:
            return company_norm in snippet_norm
        matches = sum(1 for t in tokens if t in snippet_norm)
        return matches >= max(1, len(tokens) // 2 + (len(tokens) % 2))

    @retry(
        reraise=True,
        stop=stop_after_attempt(2),
        wait=wait_exponential(multiplier=1.5, min=2, max=8),
        retry=retry_if_exception_type(SearchBlockedError),
    )
    def _search_duckduckgo(self, query: str) -> list[dict[str, str]]:
        """Realiza consulta controlada en DuckDuckGo HTML usando Playwright."""
        page = self._open_browser()
        self._delay()
        ddg_base = self.enrichment_cfg.get("duckduckgo_url", "https://html.duckduckgo.com/html/")
        url = f"{ddg_base}?q={quote_plus(query)}"
        resp = page.goto(url, wait_until="domcontentloaded")
        if resp is not None and resp.status in (403, 429, 503):
            raise SearchBlockedError(f"DuckDuckGo devolvió HTTP {resp.status}")

        soup = BeautifulSoup(page.content(), "html.parser")
        sel_cfg = self.enrichment_cfg.get("selectors", {})
        block_sel = sel_cfg.get("ddg_result_block", ".result, .results_links")
        title_sel = sel_cfg.get("ddg_result_title", ".result__a, a.result__url")
        snippet_sel = sel_cfg.get("ddg_result_snippet", ".result__snippet")

        max_res = int(self.enrichment_cfg.get("max_search_results_to_inspect", 5))
        results: list[dict[str, str]] = []
        for block in soup.select(block_sel)[:max_res]:
            title_el = block.select_one(title_sel)
            snippet_el = block.select_one(snippet_sel)
            title = title_el.get_text(" ", strip=True) if title_el else ""
            href = str(title_el.get("href", "")) if title_el else ""
            snippet = snippet_el.get_text(" ", strip=True) if snippet_el else ""
            if title or snippet:
                results.append({"title": title, "snippet": snippet, "url": href})
        return results

    def _search_google_fallback(self, query: str) -> list[dict[str, str]]:
        """Fallback controlado a Google Search si DuckDuckGo no arroja evidencia."""
        page = self._open_browser()
        self._delay()
        google_base = self.enrichment_cfg.get("google_url", "https://www.google.com/search")
        url = f"{google_base}?q={quote_plus(query)}&hl=es"
        resp = page.goto(url, wait_until="domcontentloaded")
        if resp is not None and resp.status >= 400:
            return []

        soup = BeautifulSoup(page.content(), "html.parser")
        sel_cfg = self.enrichment_cfg.get("selectors", {})
        block_sel = sel_cfg.get("google_result_block", "div.g")
        title_sel = sel_cfg.get("google_result_title", "h3")
        snippet_sel = sel_cfg.get("google_result_snippet", ".VwiC3b")

        max_res = int(self.enrichment_cfg.get("max_search_results_to_inspect", 5))
        results: list[dict[str, str]] = []
        for block in soup.select(block_sel)[:max_res]:
            title_el = block.select_one(title_sel)
            snippet_el = block.select_one(snippet_sel)
            link_el = block.select_one("a[href]")
            title = title_el.get_text(" ", strip=True) if title_el else ""
            snippet = snippet_el.get_text(" ", strip=True) if snippet_el else ""
            href = str(link_el.get("href", "")) if link_el else ""
            if title or snippet:
                results.append({"title": title, "snippet": snippet, "url": href})
        return results

    def _run_controlled_search(self, query: str) -> list[dict[str, str]]:
        """Ejecuta búsqueda web respetando motor primario y fallback."""
        try:
            results = self._search_duckduckgo(query)
            if results:
                return results
        except Exception as exc:
            logger.debug("Búsqueda primaria falló para '%s': %s", query, exc)

        try:
            return self._search_google_fallback(query)
        except Exception as exc:
            logger.debug("Búsqueda fallback falló para '%s': %s", query, exc)
            return []

    def enrich_company(self, company_name: str) -> EnrichmentResult:
        """Enriquece una constructora por catálogo local primero y luego por búsqueda web."""
        clean_original = format_company_title_case(company_name)
        norm_name = normalize_company_name(clean_original)

        if not norm_name:
            return EnrichmentResult(
                nombre_normalizado="",
                nombre_original=clean_original,
                notas="Constructora no identificada en la fuente original.",
            )

        if norm_name in self._runtime_cache:
            return self._runtime_cache[norm_name]

        # 1. Consultar catálogo local constructoras_conocidas_rd.csv
        local_row = self._known_companies.get(norm_name)
        if local_row:
            conf_raw = (local_row.get("confianza") or "").strip().lower()
            if conf_raw == "alta":
                result = EnrichmentResult(
                    nombre_normalizado=norm_name,
                    nombre_original=local_row.get("nombre_original") or clean_original,
                    rnc=local_row.get("rnc") or "Pendiente verificar",
                    telefono=local_row.get("telefono") or "Pendiente verificar",
                    confianza_rnc=ConfianzaEnriquecimiento.ALTA if local_row.get("rnc") else ConfianzaEnriquecimiento.SIN_DATOS,
                    confianza_telefono=ConfianzaEnriquecimiento.ALTA if local_row.get("telefono") else ConfianzaEnriquecimiento.SIN_DATOS,
                    fuente=local_row.get("fuente") or "Catálogo local",
                    notas=f"Verificado en catálogo local ({local_row.get('fuente', 'CSV')}).",
                )
                self._runtime_cache[norm_name] = result
                return result

        if self.dry_run or not self.enrichment_cfg.get("enabled", True):
            note = (
                "Enriquecimiento web omitido en modo dry-run."
                if self.dry_run
                else "Enriquecimiento web deshabilitado en config.yaml."
            )
            if local_row:
                note += f" Evidencia CSV previa (confianza={local_row.get('confianza', 'N/A')}): RNC={local_row.get('rnc')}, Tel={local_row.get('telefono')}"
            res = EnrichmentResult(nombre_normalizado=norm_name, nombre_original=clean_original, notas=note)
            self._runtime_cache[norm_name] = res
            return res

        # 2. Búsqueda web controlada (solo si no existe en CSV o confianza es baja/media)
        rnc_value = "Pendiente verificar"
        phone_value = "Pendiente verificar"
        rnc_conf = ConfianzaEnriquecimiento.SIN_DATOS
        phone_conf = ConfianzaEnriquecimiento.SIN_DATOS
        notes: list[str] = []

        if local_row:
            notes.append(
                f"Catálogo local con confianza '{local_row.get('confianza', 'Baja')}' "
                f"(RNC={local_row.get('rnc', '')}, Tel={local_row.get('telefono', '')})."
            )

        # Query 1: RNC
        rnc_query = f'"{clean_original}" RNC República Dominicana'
        rnc_results = self._run_controlled_search(rnc_query)
        rnc_evidence: list[tuple[str, bool, str]] = []
        for item in rnc_results:
            combined = f"{item['title']} {item['snippet']}"
            mentioned = self._company_mentioned_in_snippet(norm_name, combined)
            has_rnc_keyword = "rnc" in combined.lower() or "dgii" in combined.lower()
            for cand in self.extract_rnc_candidates(combined):
                rnc_evidence.append((cand, mentioned and has_rnc_keyword, item.get("url", "")))

        if rnc_evidence:
            high_rnc = [ev for ev in rnc_evidence if ev[1]]
            if high_rnc:
                rnc_value = high_rnc[0][0]
                rnc_conf = ConfianzaEnriquecimiento.ALTA
                notes.append(f"RNC asignado (confianza Alta) vía {high_rnc[0][2] or 'búsqueda web'}.")
            else:
                rnc_conf = ConfianzaEnriquecimiento.MEDIA
                candidates_str = ", ".join(dict.fromkeys(ev[0] for ev in rnc_evidence[:3]))
                notes.append(f"Posible RNC encontrado (confianza Media/Baja, requiere validación): {candidates_str}.")

        # Query 2: Teléfono comercial RD
        phone_query = f'"{clean_original}" teléfono OR contacto OR "809" OR "829" OR "849"'
        phone_results = self._run_controlled_search(phone_query)
        phone_evidence: list[tuple[str, bool, str]] = []
        for item in phone_results:
            combined = f"{item['title']} {item['snippet']}"
            mentioned = self._company_mentioned_in_snippet(norm_name, combined)
            for ph in self.extract_rd_phones(combined):
                phone_evidence.append((ph, mentioned, item.get("url", "")))

        if phone_evidence:
            high_phone = [ev for ev in phone_evidence if ev[1]]
            if high_phone:
                phone_value = high_phone[0][0]
                phone_conf = ConfianzaEnriquecimiento.ALTA
                notes.append(f"Teléfono asignado (confianza Alta) vía {high_phone[0][2] or 'búsqueda web'}.")
            else:
                phone_conf = ConfianzaEnriquecimiento.BAJA
                candidates_str = ", ".join(dict.fromkeys(ev[0] for ev in phone_evidence[:3]))
                notes.append(f"Posible teléfono encontrado (confianza Media/Baja): {candidates_str}.")

        if not notes:
            notes.append("Sin evidencia pública clara de RNC ni teléfono comercial.")

        result = EnrichmentResult(
            nombre_normalizado=norm_name,
            nombre_original=clean_original,
            rnc=rnc_value,
            telefono=phone_value,
            confianza_rnc=rnc_conf,
            confianza_telefono=phone_conf,
            fuente="Búsqueda web controlada",
            notas=" ".join(notes),
        )
        self._runtime_cache[norm_name] = result
        return result

    def enrich_leads(self, leads: list[Lead]) -> list[Lead]:
        """Aplica el enriquecimiento de RNC y Teléfono sobre la lista completa de leads."""
        try:
            for lead in leads:
                if lead.rnc != "Pendiente verificar" and lead.telefono != "Pendiente verificar":
                    continue
                res = self.enrich_company(lead.constructora)
                if lead.rnc == "Pendiente verificar":
                    lead.rnc = res.rnc
                if lead.telefono == "Pendiente verificar":
                    lead.telefono = res.telefono
                if res.notas:
                    lead.notas_enriquecimiento = (
                        f"{lead.notas_enriquecimiento} | {res.notas}".strip(" |")
                        if lead.notas_enriquecimiento
                        else res.notas
                    )
        finally:
            self.close()
        return leads

    def append_high_confidence_record(self, result: EnrichmentResult) -> None:
        """Opcional: registra en constructoras_conocidas_rd.csv hallazgos con confianza Alta."""
        if (
            result.confianza_rnc != ConfianzaEnriquecimiento.ALTA
            and result.confianza_telefono != ConfianzaEnriquecimiento.ALTA
        ):
            return
        if result.nombre_normalizado in self._known_companies:
            return

        with self.csv_path.open("a", encoding="utf-8-sig", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(
                [
                    result.nombre_normalizado,
                    result.nombre_original,
                    result.rnc if result.rnc != "Pendiente verificar" else "",
                    result.telefono if result.telefono != "Pendiente verificar" else "",
                    result.fuente,
                    datetime.now().strftime("%Y-%m-%d"),
                    "Alta",
                ]
            )
