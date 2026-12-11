from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Optional
from urllib.parse import urljoin

from bs4 import BeautifulSoup, Tag

from models.lead import EstadoObra, Lead
from scrapers.base import PortalInmobiliarioScraper
from utils.logger import get_logger
from utils.normalizer import strip_accents

logger = get_logger("scrapers.fiduciaria_popular")


class FiduciariaBaseScraper(PortalInmobiliarioScraper):
    """Base extensible para fiduciarias dominicanas (Popular, Banreservas, BHD, etc.)."""

    def __init__(self, portal_config: dict[str, Any], global_config: dict[str, Any], **kwargs: Any) -> None:
        super().__init__(portal_config=portal_config, global_config=global_config, **kwargs)
        self.fiduciaria_nombre: str = portal_config.get("fiduciaria", self.fuente)

    def _extract_first_text(self, node: BeautifulSoup | Tag, selector: str) -> str:
        if not selector:
            return ""
        for single_sel in (s.strip() for s in selector.split(",") if s.strip()):
            try:
                el = node.select_one(single_sel)
            except Exception:
                el = None
            if el:
                text = " ".join(el.get_text(" ", strip=True).split())
                if text:
                    return text
        return ""

    @staticmethod
    def _is_fideicomiso_activo(raw_status: str, full_text: str) -> bool:
        """Determina si el fideicomiso corresponde a un proyecto vigente/activo."""
        combined = strip_accents(f"{raw_status} {full_text}").lower()
        if any(neg in combined for neg in ("cerrado", "liquidado", "finalizado", "inactivo", "entregado")):
            return False
        if not raw_status.strip():
            # Si no hay etiqueta explícita de cierre, se asume listado de proyectos vigentes
            return True
        return "activo" in combined or "vigente" in combined or "en curso" in combined

    @staticmethod
    def _infer_fiduciary_stage(text: str) -> str:
        """Normaliza Estado_Obra a 'En planos' o 'En construcción' según el texto disponible."""
        normalized = strip_accents(text).lower()
        if any(
            kw in normalized
            for kw in (
                "en construccion",
                "construccion",
                "ejecucion",
                "levantamiento",
                "obra gris",
                "edificacion en curso",
            )
        ):
            return EstadoObra.EN_CONSTRUCCION.value
        return EstadoObra.EN_PLANOS.value

    @staticmethod
    def _extract_developer_from_text(text: str) -> str:
        """Busca mención explícita de promotora o constructora dentro del texto descriptivo."""
        patterns = [
            r"(?:promotora|constructora|desarrollador[a]?|fideicomitente)\s*[:\-]\s*([A-ZÁÉÍÓÚÑ0-9][^.,;\n]{3,70})",
            r"(?:desarrollado por|construido por)\s+([A-ZÁÉÍÓÚÑ0-9][^.,;\n]{3,70})",
        ]
        for pattern in patterns:
            match = re.search(pattern, text, flags=re.IGNORECASE)
            if match:
                return " ".join(match.group(1).split()).strip()
        return ""


class FiduciariaPopularScraper(FiduciariaBaseScraper):
    """Scraper para proyectos de fideicomisos activos en Fiduciaria Popular."""

    def get_project_list_urls(self, max_pages: Optional[int] = None) -> list[str]:
        """Retorna la URL principal del directorio de proyectos de Fiduciaria Popular."""
        return [self.start_url]

    def parse_project_card(self, html: str) -> list[dict[str, Any]]:
        """Extrae proyectos activos desde tarjetas o tablas SharePoint de Fiduciaria Popular."""
        soup = BeautifulSoup(html, "html.parser")
        card_selector = self.selectors.get("project_card", ".proyecto-item, .card")
        elements = soup.select(card_selector)
        cards: list[dict[str, Any]] = []

        for el in elements:
            try:
                # Omitir filas de encabezado de tabla SharePoint
                if el.name == "tr" and el.find("th"):
                    continue

                raw_text = " ".join(el.get_text(" ", strip=True).split())
                if not raw_text:
                    continue

                title = self._extract_first_text(el, self.selectors.get("card_title", "h2, h3, h4"))
                if not title or len(title) < 3:
                    continue

                raw_status = self._extract_first_text(el, self.selectors.get("card_status", ".estado"))
                if not self._is_fideicomiso_activo(raw_status, raw_text):
                    logger.debug("[%s] Proyecto omitido por no estar Activo: %s", self.fuente, title)
                    continue

                link_el = el.select_one(self.selectors.get("card_link", "a[href]"))
                detail_url = (
                    urljoin(self.base_url, str(link_el.get("href")).strip())
                    if link_el and link_el.get("href")
                    else self.start_url
                )

                location = self._extract_first_text(el, self.selectors.get("card_location", ".ubicacion"))
                developer = (
                    self._extract_first_text(el, self.selectors.get("card_developer", ".promotora"))
                    or self._extract_developer_from_text(raw_text)
                )
                description = self._extract_first_text(el, self.selectors.get("card_description", "p"))

                cards.append(
                    {
                        "proyecto": title,
                        "url_proyecto": detail_url,
                        "estado_raw": f"{raw_status} {description} {raw_text}".strip(),
                        "ubicacion": location,
                        "constructora": developer,
                    }
                )
            except Exception as exc:
                logger.debug("[%s] Error parseando elemento de proyecto: %s", self.fuente, exc)

        return cards

    def parse_project_detail(
        self,
        url: str,
        preliminary_data: Optional[dict[str, Any]] = None,
    ) -> Optional[Lead]:
        """Visita la ficha del fideicomiso si tiene URL propia y construye el Lead."""
        pre = preliminary_data or {}
        proyecto = str(pre.get("proyecto") or "").strip()
        if not proyecto:
            return None

        ubicacion = str(pre.get("ubicacion") or "").strip()
        constructora = str(pre.get("constructora") or "").strip()
        stage_source_text = str(pre.get("estado_raw") or "")

        # Si el enlace apunta a una página interna distinta al listado, inspeccionar detalle
        if url and url != self.start_url and url.startswith("http"):
            try:
                html = self.fetch_html(url, wait_selector=self.selectors.get("detail_container", "main"))
                soup = BeautifulSoup(html, "html.parser")
                detail_desc = self._extract_first_text(soup, self.selectors.get("detail_description", "main p"))
                detail_status = self._extract_first_text(soup, self.selectors.get("detail_status", ".estado"))

                if not self._is_fideicomiso_activo(detail_status, detail_desc):
                    return None

                stage_source_text = f"{stage_source_text} {detail_status} {detail_desc}".strip()

                if not ubicacion:
                    ubicacion = self._extract_first_text(soup, self.selectors.get("detail_location", ".ubicacion"))
                if not constructora:
                    constructora = (
                        self._extract_first_text(soup, self.selectors.get("detail_developer", ".promotora"))
                        or self._extract_developer_from_text(detail_desc)
                    )
            except Exception as exc:
                logger.warning("[%s] No se pudo abrir detalle %s (%s); usando datos del listado.", self.fuente, url, exc)

        estado_obra = self._infer_fiduciary_stage(stage_source_text)

        return Lead(
            proyecto=proyecto,
            ubicacion=ubicacion or "República Dominicana (ver ficha)",
            estado_obra=estado_obra,
            constructora=constructora or "Pendiente verificar",
            fiduciaria=self.fiduciaria_nombre,
            url_proyecto=url or self.start_url,
            fuente=self.fuente,
            fecha_extraccion=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        )
