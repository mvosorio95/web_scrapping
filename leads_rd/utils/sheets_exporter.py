from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Sequence

from utils.logger import get_logger

logger = get_logger("sheets_exporter")

SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets"


def build_spreadsheet_create_payload(title: str, sheet_title: str = "Leads_Obras_RD") -> dict:
    """Construye el payload inicial para crear un Google Sheet con pestaña dedicada."""
    return {
        "properties": {"title": title},
        "sheets": [
            {
                "properties": {
                    "title": sheet_title,
                    "gridProperties": {"frozenRowCount": 1},
                }
            }
        ],
    }


def build_formatting_requests(sheet_id: int, row_count: int, col_count: int) -> list[dict]:
    """Genera peticiones batchUpdate para encabezado oscuro, congelado y autoajuste."""
    requests: list[dict] = [
        {
            "repeatCell": {
                "range": {
                    "sheetId": sheet_id,
                    "startRowIndex": 0,
                    "endRowIndex": 1,
                    "startColumnIndex": 0,
                    "endColumnIndex": col_count,
                },
                "cell": {
                    "userEnteredFormat": {
                        "backgroundColor": {"red": 0.06, "green": 0.09, "blue": 0.16},
                        "horizontalAlignment": "CENTER",
                        "textFormat": {
                            "foregroundColor": {"red": 1.0, "green": 1.0, "blue": 1.0},
                            "bold": True,
                            "fontSize": 10,
                        },
                    }
                },
                "fields": "userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)",
            }
        },
        {
            "setBasicFilter": {
                "filter": {
                    "range": {
                        "sheetId": sheet_id,
                        "startRowIndex": 0,
                        "endRowIndex": max(1, row_count),
                        "startColumnIndex": 0,
                        "endColumnIndex": col_count,
                    }
                }
            }
        },
        {
            "autoResizeDimensions": {
                "dimensions": {
                    "sheetId": sheet_id,
                    "dimension": "COLUMNS",
                    "startIndex": 0,
                    "endIndex": col_count,
                }
            }
        },
    ]
    return requests


def _api_request(url: str, method: str, access_token: str, payload: dict) -> dict:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method=method,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Sheets API HTTP {exc.code}: {err_body}") from exc


def export_rows_to_google_sheets(
    headers: Sequence[str],
    rows: Sequence[Sequence[str]],
    title: str,
    access_token: str,
    sheet_title: str = "Leads_Obras_RD",
) -> str:
    """Crea un Google Sheet con los resultados del pipeline y devuelve su URL directa."""
    if not access_token.strip():
        raise ValueError("Se requiere un access_token OAuth válido para exportar a Google Sheets.")

    created = _api_request(
        SHEETS_API_BASE,
        "POST",
        access_token.strip(),
        build_spreadsheet_create_payload(title=title, sheet_title=sheet_title),
    )

    spreadsheet_id: str = created["spreadsheetId"]
    spreadsheet_url: str = created.get(
        "spreadsheetUrl",
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
    )
    sheet_id: int = int(created["sheets"][0]["properties"]["sheetId"])

    values = [list(headers), *[list(r) for r in rows]]
    range_name = urllib.parse.quote(f"'{sheet_title}'!A1")
    _api_request(
        f"{SHEETS_API_BASE}/{spreadsheet_id}/values/{range_name}?valueInputOption=USER_ENTERED",
        "PUT",
        access_token.strip(),
        {"values": values},
    )

    format_requests = build_formatting_requests(
        sheet_id=sheet_id,
        row_count=len(values),
        col_count=len(headers),
    )
    _api_request(
        f"{SHEETS_API_BASE}/{spreadsheet_id}:batchUpdate",
        "POST",
        access_token.strip(),
        {"requests": format_requests},
    )

    logger.info("Google Sheet creado exitosamente: %s (%d filas)", spreadsheet_url, len(rows))
    return spreadsheet_url
