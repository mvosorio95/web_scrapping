#!/usr/bin/env python3
"""Punto de entrada principal del pipeline de prospección Leads Obras Activas RD."""

from __future__ import annotations

import argparse
import os
import platform
import subprocess
import sys
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv

from enrichment.enriquecedor_rd import EnriquecedorEmpresaRD
from models.lead import Lead
from scrapers.drlistings import DRListingsScraper
from scrapers.fiduciaria_popular import FiduciariaPopularScraper
from utils.checkpoint import CheckpointManager
from utils.exporter import (
    EXCEL_COLUMNS,
    consolidate_leads_dataframe,
    export_leads_to_csv,
    export_leads_to_excel,
)
from utils.logger import setup_logger
from utils.sheets_exporter import export_rows_to_google_sheets


BASE_DIR = Path(__file__).resolve().parent


def load_config(config_path: Path) -> dict[str, Any]:
    """Carga config.yaml y aplica sobreescrituras de variables de entorno."""
    if not config_path.exists():
        raise FileNotFoundError(f"Archivo de configuración no encontrado: {config_path}")

    with config_path.open("r", encoding="utf-8") as fh:
        config: dict[str, Any] = yaml.safe_load(fh) or {}

    # Overrides opcionales vía .env
    if os.getenv("LEADS_RD_HEADLESS"):
        config.setdefault("browser", {})["headless"] = os.getenv("LEADS_RD_HEADLESS", "true").lower() == "true"
    if os.getenv("LEADS_RD_MIN_DELAY"):
        config.setdefault("rate_limiting", {})["min_delay_seconds"] = float(os.environ["LEADS_RD_MIN_DELAY"])
    if os.getenv("LEADS_RD_MAX_DELAY"):
        config.setdefault("rate_limiting", {})["max_delay_seconds"] = float(os.environ["LEADS_RD_MAX_DELAY"])
    if os.getenv("LEADS_RD_CHECKPOINT_INTERVAL"):
        config.setdefault("app", {})["checkpoint_interval"] = int(os.environ["LEADS_RD_CHECKPOINT_INTERVAL"])
    if os.getenv("LEADS_RD_DRY_RUN"):
        config.setdefault("app", {})["dry_run"] = os.getenv("LEADS_RD_DRY_RUN", "false").lower() == "true"
    if os.getenv("LEADS_RD_MAX_PROJECTS"):
        config.setdefault("app", {})["max_projects"] = int(os.environ["LEADS_RD_MAX_PROJECTS"])

    return config


def resolve_path(raw_path: str) -> Path:
    """Resuelve rutas relativas respecto al directorio raíz del proyecto."""
    p = Path(raw_path)
    return p if p.is_absolute() else BASE_DIR / p


def open_file_native(file_path: Path) -> None:
    """Abre el archivo Excel generado usando el comando nativo del sistema operativo."""
    system = platform.system().lower()
    try:
        if system == "windows":
            os.startfile(str(file_path))  # type: ignore[attr-defined]
        elif system == "darwin":
            subprocess.Popen(["open", str(file_path)])
        else:
            subprocess.Popen(["xdg-open", str(file_path)])
    except Exception as exc:
        print(f"No se pudo abrir automáticamente {file_path}: {exc}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Leads Obras Activas RD — Scraping ético y enriquecimiento B2B para construcción."
    )
    parser.add_argument(
        "--config",
        type=str,
        default=str(BASE_DIR / "config.yaml"),
        help="Ruta al archivo config.yaml",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Verifica acceso a portales y configuración sin scraping masivo ni búsquedas web.",
    )
    parser.add_argument(
        "--max-projects",
        type=int,
        default=None,
        help="Límite máximo de proyectos a extraer por ejecución (útil para pruebas).",
    )
    parser.add_argument(
        "--max-pages",
        type=int,
        default=None,
        help="Límite máximo de páginas de listado a recorrer por portal.",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Ignora checkpoint previo e inicia desde cero.",
    )
    parser.add_argument(
        "--auto-resume",
        action="store_true",
        help="Reanuda automáticamente desde checkpoint previo sin preguntar en consola.",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Activa nivel de logging DEBUG.",
    )
    parser.add_argument(
        "--open-excel",
        action="store_true",
        help="Abre automáticamente el Excel generado al finalizar.",
    )
    parser.add_argument(
        "--sheets-token",
        type=str,
        default=None,
        help="Token OAuth de Google Sheets para crear automáticamente un archivo en Google Sheets con los resultados.",
    )
    return parser.parse_args()


def main() -> int:
    load_dotenv(BASE_DIR / ".env")
    args = parse_args()

    config = load_config(Path(args.config))
    paths_cfg = config.get("paths", {})
    app_cfg = config.get("app", {})

    log_level = "DEBUG" if args.debug else os.getenv("LEADS_RD_LOG_LEVEL", "INFO")
    logger = setup_logger(
        name="leads_rd",
        log_dir=resolve_path(paths_cfg.get("log_dir", "data/logs")),
        level=log_level,
    )

    dry_run: bool = bool(args.dry_run or app_cfg.get("dry_run", False))
    max_projects: int | None = args.max_projects if args.max_projects is not None else app_cfg.get("max_projects")
    checkpoint_interval: int = int(app_cfg.get("checkpoint_interval", 25))

    checkpoint_mgr = CheckpointManager(
        checkpoint_path=resolve_path(paths_cfg.get("checkpoint_csv", "data/checkpoint_leads_rd.csv")),
        interval=checkpoint_interval,
    )

    all_leads: list[Lead] = []
    skip_urls: set[str] = set()

    if not dry_run and not args.no_resume and checkpoint_mgr.exists():
        should_resume = True
        if app_cfg.get("resume_prompt", True) and not args.auto_resume and sys.stdin.isatty():
            answer = input(
                f"\nSe detectó un checkpoint previo en '{checkpoint_mgr.checkpoint_path}'. "
                "¿Desea reanudar y omitir URLs ya procesadas? [S/n]: "
            ).strip().lower()
            should_resume = answer in {"", "s", "si", "sí", "y", "yes"}

        if should_resume:
            all_leads = checkpoint_mgr.load()
            skip_urls = {lead.url_proyecto for lead in all_leads if lead.url_proyecto}
            logger.info("Reanudando ejecución con %d leads previos.", len(all_leads))
        else:
            checkpoint_mgr.clear()

    def handle_new_lead(lead: Lead) -> None:
        all_leads.append(lead)
        if not dry_run and len(all_leads) % checkpoint_interval == 0:
            checkpoint_mgr.save(all_leads)

    portals_cfg = config.get("portals", {})
    scrapers = []

    if portals_cfg.get("drlistings", {}).get("enabled", True):
        scrapers.append(
            DRListingsScraper(
                portal_config=portals_cfg["drlistings"],
                global_config=config,
                dry_run=dry_run,
                skip_urls=skip_urls,
                on_lead_extracted=handle_new_lead,
            )
        )

    if portals_cfg.get("fiduciaria_popular", {}).get("enabled", True):
        scrapers.append(
            FiduciariaPopularScraper(
                portal_config=portals_cfg["fiduciaria_popular"],
                global_config=config,
                dry_run=dry_run,
                skip_urls=skip_urls,
                on_lead_extracted=handle_new_lead,
            )
        )

    logger.info("=== Iniciando Pipeline Leads Obras Activas RD (dry_run=%s) ===", dry_run)

    for scraper in scrapers:
        remaining = None
        if max_projects is not None:
            remaining = max(0, max_projects - len(all_leads))
            if remaining == 0:
                logger.info("Límite --max-projects (%d) alcanzado.", max_projects)
                break
        try:
            scraper.scrape(max_pages=args.max_pages, max_projects=remaining)
            if not dry_run and all_leads:
                checkpoint_mgr.save(all_leads)
        except Exception as exc:
            logger.exception("Fallo controlado en módulo %s: %s", scraper.fuente, exc)

    if dry_run:
        logger.info("Dry-run completado sin generar archivos de salida.")
        return 0

    if all_leads:
        enriquecedor = EnriquecedorEmpresaRD(
            known_companies_csv=resolve_path(paths_cfg.get("known_companies_csv", "data/constructoras_conocidas_rd.csv")),
            global_config=config,
            dry_run=dry_run,
        )
        enriquecedor.enrich_leads(all_leads)
        checkpoint_mgr.save(all_leads)

    dedup_cfg = config.get("deduplication", {})
    df = consolidate_leads_dataframe(
        all_leads,
        enable_fuzzy=bool(dedup_cfg.get("enable_fuzzy", True)),
        fuzzy_threshold=int(dedup_cfg.get("fuzzy_threshold", 88)),
    )

    output_dir = resolve_path(paths_cfg.get("output_dir", "data/output"))
    output_prefix = paths_cfg.get("output_prefix", "Leads_Obras_Activas_RD")

    output_file = export_leads_to_excel(
        df=df,
        output_dir=output_dir,
        output_prefix=output_prefix,
    )
    csv_file = export_leads_to_csv(
        df=df,
        output_dir=output_dir,
        output_prefix=output_prefix,
    )

    logger.info(
        "=== Pipeline completado: %d leads consolidados en %s y %s ===",
        len(df),
        output_file,
        csv_file,
    )

    sheets_token = args.sheets_token or os.getenv("LEADS_RD_SHEETS_TOKEN", "").strip()
    if sheets_token:
        try:
            from datetime import datetime as _dt

            sheet_title = f"{output_prefix}_{_dt.now().strftime('%Y-%m-%d')}"
            rows = df.fillna("").astype(str).values.tolist() if not df.empty else []
            sheets_url = export_rows_to_google_sheets(
                headers=EXCEL_COLUMNS,
                rows=rows,
                title=sheet_title,
                access_token=sheets_token,
            )
            logger.info("Resultados exportados a Google Sheets: %s", sheets_url)
            print(f"\nGoogle Sheet generado: {sheets_url}\n")
        except Exception as exc:
            logger.error("No se pudo exportar a Google Sheets: %s", exc)

    if args.open_excel:
        open_file_native(output_file)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
