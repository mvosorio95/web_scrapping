from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Sequence

import pandas as pd
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from models.lead import Lead
from utils.logger import get_logger
from utils.normalizer import (
    build_linkedin_search_terms,
    compute_sales_priority,
    deduplicate_leads,
)

logger = get_logger("exporter")

EXCEL_COLUMNS = [
    "Prioridad_Venta",
    "Proyecto",
    "Constructora",
    "RNC",
    "Telefono",
    "Estado_Obra",
    "Ubicacion",
    "Precio_Desde",
    "Fecha_Entrega",
    "Termino_Busqueda_LinkedIn",
    "URL_Proyecto",
    "Fuente",
    "Fecha_Extraccion",
    "Notas_Enriquecimiento",
]

PRIORITY_ORDER = {"ALTA": 0, "MEDIA": 1, "BAJA": 2}

PRIORITY_FILLS = {
    "ALTA": PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid"),   # Verde claro (oportunidad inmediata)
    "MEDIA": PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid"),  # Ámbar claro (preventa/planos)
    "BAJA": PatternFill(start_color="F1F5F9", end_color="F1F5F9", fill_type="solid"),   # Gris neutro
}

PRIORITY_FONTS = {
    "ALTA": Font(name="Calibri", size=11, bold=True, color="166534"),
    "MEDIA": Font(name="Calibri", size=11, bold=True, color="92400E"),
    "BAJA": Font(name="Calibri", size=11, bold=False, color="475569"),
}


def consolidate_leads_dataframe(
    leads: Sequence[Lead],
    enable_fuzzy: bool = True,
    fuzzy_threshold: int = 88,
) -> pd.DataFrame:
    """Consolida, deduplica, prioriza y ordena todos los leads en un DataFrame."""
    prepared: list[Lead] = []
    for lead in leads:
        lead.prioridad_venta = compute_sales_priority(lead.estado_obra)
        if not lead.termino_busqueda_linkedin:
            lead.termino_busqueda_linkedin = build_linkedin_search_terms(lead.constructora)
        prepared.append(lead)

    deduped = deduplicate_leads(
        prepared,
        enable_fuzzy=enable_fuzzy,
        fuzzy_threshold=fuzzy_threshold,
    )

    rows = [lead.to_export_dict() for lead in deduped]
    if not rows:
        return pd.DataFrame(columns=EXCEL_COLUMNS)

    df = pd.DataFrame(rows, columns=EXCEL_COLUMNS)
    df["_sort_key"] = df["Prioridad_Venta"].map(PRIORITY_ORDER).fillna(9)
    df = df.sort_values(by=["_sort_key", "Proyecto"], ascending=[True, True]).drop(columns=["_sort_key"])
    df = df.reset_index(drop=True)
    return df


def export_leads_to_excel(
    df: pd.DataFrame,
    output_dir: str | Path = "data/output",
    output_prefix: str = "Leads_Obras_Activas_RD",
) -> Path:
    """Exporta el DataFrame consolidado a un Excel profesional con formato openpyxl."""
    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    date_str = datetime.now().strftime("%Y-%m-%d")
    target_file = out_path / f"{output_prefix}_{date_str}.xlsx"

    with pd.ExcelWriter(target_file, engine="openpyxl") as writer:
        df.to_excel(writer, sheet_name="Leads_Obras_RD", index=False)
        ws = writer.sheets["Leads_Obras_RD"]

        # Encabezado profesional congelado y con filtros automáticos
        ws.freeze_panes = "A2"
        last_col = get_column_letter(len(EXCEL_COLUMNS))
        last_row = max(2, len(df) + 1)
        ws.auto_filter.ref = f"A1:{last_col}{last_row}"

        header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        header_alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

        for col_idx in range(1, len(EXCEL_COLUMNS) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = header_alignment
        ws.row_dimensions[1].height = 28

        # Estilos de filas y colorimetría según Prioridad_Venta
        default_font = Font(name="Calibri", size=10, color="0F172A")
        link_font = Font(name="Calibri", size=10, color="1D4ED8", underline="single")
        body_align = Alignment(vertical="center", wrap_text=True)
        center_align = Alignment(horizontal="center", vertical="center")

        url_col_idx = EXCEL_COLUMNS.index("URL_Proyecto") + 1
        prio_col_idx = EXCEL_COLUMNS.index("Prioridad_Venta") + 1

        for row_idx in range(2, len(df) + 2):
            ws.row_dimensions[row_idx].height = 24
            prio_val = str(ws.cell(row=row_idx, column=prio_col_idx).value or "BAJA").upper()

            for col_idx in range(1, len(EXCEL_COLUMNS) + 1):
                cell = ws.cell(row=row_idx, column=col_idx)
                cell.font = default_font
                cell.alignment = body_align

                if col_idx == prio_col_idx:
                    cell.fill = PRIORITY_FILLS.get(prio_val, PRIORITY_FILLS["BAJA"])
                    cell.font = PRIORITY_FONTS.get(prio_val, PRIORITY_FONTS["BAJA"])
                    cell.alignment = center_align
                elif col_idx == url_col_idx and isinstance(cell.value, str) and cell.value.startswith("http"):
                    cell.hyperlink = cell.value
                    cell.font = link_font

        # Ajuste inteligente de anchos de columna
        min_widths = {
            "Prioridad_Venta": 16,
            "Proyecto": 30,
            "Constructora": 28,
            "RNC": 16,
            "Telefono": 16,
            "Estado_Obra": 18,
            "Ubicacion": 26,
            "Precio_Desde": 18,
            "Fecha_Entrega": 16,
            "Termino_Busqueda_LinkedIn": 44,
            "URL_Proyecto": 36,
            "Fuente": 20,
            "Fecha_Extraccion": 20,
            "Notas_Enriquecimiento": 42,
        }
        for col_idx, col_name in enumerate(EXCEL_COLUMNS, start=1):
            max_len = min_widths.get(col_name, 18)
            if not df.empty:
                sample_max = int(df[col_name].astype(str).map(len).max())
                max_len = max(max_len, min(sample_max + 4, 52))
            ws.column_dimensions[get_column_letter(col_idx)].width = max_len

    logger.info("Excel profesional generado en: %s (%d filas)", target_file, len(df))
    return target_file


def export_leads_to_csv(
    df: pd.DataFrame,
    output_dir: str | Path = "data/output",
    output_prefix: str = "Leads_Obras_Activas_RD",
) -> Path:
    """Exporta un archivo CSV UTF-8 con los resultados consolidados para Google Sheets o respaldo."""
    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    date_str = datetime.now().strftime("%Y-%m-%d")
    csv_file = out_path / f"{output_prefix}_{date_str}.csv"
    df.to_csv(csv_file, index=False, encoding="utf-8-sig")
    logger.info("CSV generado en: %s (%d filas)", csv_file, len(df))
    return csv_file

