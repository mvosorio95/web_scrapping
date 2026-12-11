from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher
from typing import Iterable, Sequence

from models.lead import EstadoObra, Lead, PrioridadVenta

try:
    from rapidfuzz import fuzz as _rapidfuzz
except ImportError:
    _rapidfuzz = None

# Términos societarios y genéricos a remover en la normalización de constructoras RD
_LEGAL_SUFFIXES_PATTERN = re.compile(
    r"\b("
    r"s\.?\s*r\.?\s*l\.?|"
    r"s\.?\s*a\.?\s*s\.?|"
    r"s\.?\s*a\.?|"
    r"e\.?\s*i\.?\s*r\.?\s*l\.?|"
    r"c\.?\s*x\.?\s*a\.?|"
    r"c\.?\s*por\s*a\.?|"
    r"inc\.?|corp\.?|llc|ltd\.?"
    r")\b",
    flags=re.IGNORECASE,
)

_GENERIC_PREFIXES_PATTERN = re.compile(
    r"\b("
    r"constructora|desarrolladora|inmobiliaria|inversiones|"
    r"ingenieria|ingenieros|proyectos|grupo|consolidadora|"
    r"promotora|edificaciones|ing\.?|arq\.?"
    r")\b",
    flags=re.IGNORECASE,
)

_PROJECT_STOPWORDS_PATTERN = re.compile(
    r"\b(residencial|torre|proyecto|condominio|apartamentos|villas|plaza)\b",
    flags=re.IGNORECASE,
)


def strip_accents(text: str) -> str:
    """Elimina tildes y diacríticos manteniendo ASCII legible."""
    normalized = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in normalized if not unicodedata.combining(ch))


def normalize_company_name(name: str, strip_generic_words: bool = True) -> str:
    """Normaliza el nombre de una constructora o promotora dominicana para matching y lookup.

    Ejemplos:
      'Constructora Bisonó, S.R.L.' -> 'bisono'
      'ING. PÉREZ & ASOCIADOS S.A.' -> 'perez y asociados' / 'perez asociados'
    """
    if not name or name.strip().lower() in {"pendiente verificar", "n/a", "no especificado", "-"}:
        return ""

    cleaned = strip_accents(name).lower()
    cleaned = cleaned.replace("&", " y ")
    cleaned = _LEGAL_SUFFIXES_PATTERN.sub(" ", cleaned)
    if strip_generic_words:
        cleaned = _GENERIC_PREFIXES_PATTERN.sub(" ", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def format_company_title_case(name: str) -> str:
    """Formatea un nombre comercial de empresa en Title Case limpio."""
    if not name:
        return "Pendiente verificar"
    clean = " ".join(name.split()).strip()
    if not clean:
        return "Pendiente verificar"
    return clean.title() if clean.isupper() or clean.islower() else clean


def normalize_project_name(name: str) -> str:
    """Normaliza el nombre de un proyecto inmobiliario para detección de duplicados."""
    if not name:
        return ""
    cleaned = strip_accents(name).lower()
    cleaned = _PROJECT_STOPWORDS_PATTERN.sub(" ", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def normalize_project_status(raw_status: str) -> str:
    """Mapea textos variados de portales y fiduciarias a los estados estándar del pipeline."""
    if not raw_status:
        return EstadoObra.OTRO.value

    text = strip_accents(raw_status).lower().strip()

    if any(kw in text for kw in ("pre-construccion", "pre construccion", "preconstruccion")):
        return EstadoObra.PRE_CONSTRUCCION.value

    if any(
        kw in text
        for kw in (
            "en construccion",
            "construccion",
            "en ejecucion",
            "ejecucion",
            "obra gris",
            "terminacion",
            "en desarrollo",
        )
    ):
        return EstadoObra.EN_CONSTRUCCION.value

    if any(kw in text for kw in ("en planos", "planos", "lanzamiento", "proyecto nuevo")):
        return EstadoObra.EN_PLANOS.value

    if any(kw in text for kw in ("pre-venta", "pre venta", "preventa", "venta en planos")):
        return EstadoObra.PRE_VENTA.value

    if "activo" in text or "vigente" in text:
        return EstadoObra.EN_PLANOS.value

    return EstadoObra.OTRO.value


def is_valid_lead_status(status: str, valid_statuses: Iterable[str]) -> bool:
    """Verifica si el estado normalizado pertenece a los estados objetivo."""
    normalized = normalize_project_status(status)
    valid_set = {s.strip().lower() for s in valid_statuses}
    return normalized.lower() in valid_set


def compute_sales_priority(estado_obra: str) -> str:
    """Calcula Prioridad_Venta:
    - ALTA: En construcción
    - MEDIA: En planos / Pre-Construcción / Pre-venta
    - BAJA: resto
    """
    normalized = normalize_project_status(estado_obra)
    if normalized == EstadoObra.EN_CONSTRUCCION.value:
        return PrioridadVenta.ALTA.value
    if normalized in {
        EstadoObra.EN_PLANOS.value,
        EstadoObra.PRE_CONSTRUCCION.value,
        EstadoObra.PRE_VENTA.value,
    }:
        return PrioridadVenta.MEDIA.value
    return PrioridadVenta.BAJA.value


def build_linkedin_search_terms(constructora: str) -> str:
    """Genera términos sugeridos de búsqueda en LinkedIn para tomadores de decisión."""
    clean = " ".join(constructora.split()).strip()
    if not clean or clean.lower() == "pendiente verificar":
        return "Pendiente verificar constructora"

    queries = [
        f"Gerente de Compras {clean}",
        f"Director de Proyectos {clean}",
        f"Gerente de Compras {clean} República Dominicana",
    ]
    return " | ".join(queries)


def _similarity_score(a: str, b: str) -> float:
    """Calcula similitud 0-100 usando rapidfuzz si está disponible o SequenceMatcher."""
    if not a or not b:
        return 0.0
    if _rapidfuzz is not None:
        return float(_rapidfuzz.token_sort_ratio(a, b))
    return SequenceMatcher(None, a, b).ratio() * 100.0


def _lead_completeness_score(lead: Lead) -> int:
    """Puntaje de completitud para decidir qué registro conservar ante duplicados."""
    score = 0
    for val in (lead.constructora, lead.rnc, lead.telefono, lead.ubicacion, lead.precio_desde, lead.fecha_entrega):
        if val and val.lower() not in {"pendiente verificar", "no especificada", "no especificado", "n/a"}:
            score += 1
    if lead.estado_obra == EstadoObra.EN_CONSTRUCCION.value:
        score += 2
    return score


def deduplicate_leads(
    leads: Sequence[Lead],
    enable_fuzzy: bool = True,
    fuzzy_threshold: int = 88,
) -> list[Lead]:
    """Elimina duplicados combinando (Proyecto normalizado + Constructora normalizada).

    Soporta coincidencia exacta y fuzzy matching opcional. Conserva el lead más completo.
    """
    unique_leads: list[Lead] = []
    exact_index: dict[tuple[str, str], int] = {}

    for lead in leads:
        proj_norm = normalize_project_name(lead.proyecto)
        comp_norm = normalize_company_name(lead.constructora)
        lead.proyecto_normalizado = proj_norm
        lead.constructora_normalizada = comp_norm

        key = (proj_norm, comp_norm)
        if key in exact_index:
            idx = exact_index[key]
            if _lead_completeness_score(lead) > _lead_completeness_score(unique_leads[idx]):
                unique_leads[idx] = lead
            continue

        matched_idx: int | None = None
        if enable_fuzzy and proj_norm:
            for idx, existing in enumerate(unique_leads):
                ex_proj = existing.proyecto_normalizado or ""
                ex_comp = existing.constructora_normalizada or ""
                proj_sim = _similarity_score(proj_norm, ex_proj)
                if proj_sim >= fuzzy_threshold:
                    # Si ambas constructoras están identificadas, exigir también similitud razonable
                    if comp_norm and ex_comp:
                        comp_sim = _similarity_score(comp_norm, ex_comp)
                        if comp_sim >= fuzzy_threshold:
                            matched_idx = idx
                            break
                    else:
                        # Uno de los dos no tiene constructora definida -> mismo proyecto
                        matched_idx = idx
                        break

        if matched_idx is not None:
            if _lead_completeness_score(lead) > _lead_completeness_score(unique_leads[matched_idx]):
                unique_leads[matched_idx] = lead
        else:
            exact_index[key] = len(unique_leads)
            unique_leads.append(lead)

    return unique_leads


_RNC_REGEX = re.compile(
    r"\b(?:"
    r"(?:1|4|5)[-\s]?\d{2}[-\s]?\d{5}[-\s]?\d|"
    r"\d{3}[-\s]?\d{7}[-\s]?\d|"
    r"\d{9}|\d{11}"
    r")\b"
)

_PHONE_RD_REGEX = re.compile(
    r"(?:\+?1[-\s.]?)?\(?(809|829|849)\)?[-\s.]?(\d{3})[-\s.]?(\d{4})\b"
)


def extract_rnc_candidates(text: str) -> list[str]:
    """Extrae candidatos de RNC dominicano (9 u 11 dígitos) formateados de forma estándar."""
    candidates: list[str] = []
    seen: set[str] = set()
    for match in _RNC_REGEX.finditer(text):
        digits = re.sub(r"\D", "", match.group(0))
        if len(digits) not in (9, 11) or len(set(digits)) <= 2:
            continue
        formatted = (
            f"{digits[0]}-{digits[1:3]}-{digits[3:8]}-{digits[8]}"
            if len(digits) == 9
            else f"{digits[0:3]}-{digits[3:10]}-{digits[10]}"
        )
        if formatted not in seen:
            seen.add(formatted)
            candidates.append(formatted)
    return candidates


def extract_rd_phones(text: str) -> list[str]:
    """Extrae y normaliza teléfonos dominicanos (809/829/849-xxx-xxxx)."""
    phones: list[str] = []
    seen: set[str] = set()
    for area, prefix, line in _PHONE_RD_REGEX.findall(text):
        formatted = f"{area}-{prefix}-{line}"
        if formatted not in seen:
            seen.add(formatted)
            phones.append(formatted)
    return phones

