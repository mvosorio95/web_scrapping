from __future__ import annotations

import csv
from pathlib import Path
from typing import Iterable

from models.lead import Lead
from utils.logger import get_logger

logger = get_logger("checkpoint")

CHECKPOINT_FIELDS = [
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
    "Fiduciaria",
]


class CheckpointManager:
    """Gestiona checkpoints incrementales en CSV para reanudar ejecuciones interrumpidas."""

    def __init__(self, checkpoint_path: str | Path, interval: int = 25) -> None:
        self.checkpoint_path = Path(checkpoint_path)
        self.interval = max(1, interval)
        self.checkpoint_path.parent.mkdir(parents=True, exist_ok=True)

    def exists(self) -> bool:
        """Indica si existe un checkpoint previo con datos."""
        return self.checkpoint_path.exists() and self.checkpoint_path.stat().st_size > 0

    def load(self) -> list[Lead]:
        """Carga los leads almacenados en el checkpoint previo."""
        if not self.exists():
            return []

        leads: list[Lead] = []
        with self.checkpoint_path.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                if not row.get("URL_Proyecto"):
                    continue
                try:
                    leads.append(Lead.from_dict(row))
                except Exception as exc:
                    logger.warning("Fila inválida ignorada en checkpoint: %s", exc)

        logger.info("Checkpoint cargado: %d leads recuperados desde %s", len(leads), self.checkpoint_path)
        return leads

    def get_processed_urls(self) -> set[str]:
        """Devuelve el conjunto de URLs ya procesadas en el checkpoint."""
        return {lead.url_proyecto for lead in self.load() if lead.url_proyecto}

    def save(self, leads: Iterable[Lead]) -> None:
        """Guarda de forma atómica los leads acumulados en el archivo de checkpoint."""
        lead_list = list(leads)
        temp_path = self.checkpoint_path.with_suffix(".csv.tmp")
        with temp_path.open("w", encoding="utf-8-sig", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=CHECKPOINT_FIELDS)
            writer.writeheader()
            for lead in lead_list:
                row = lead.to_export_dict()
                row["Fiduciaria"] = lead.fiduciaria
                writer.writerow(row)

        temp_path.replace(self.checkpoint_path)
        logger.debug("Checkpoint guardado con %d registros en %s", len(lead_list), self.checkpoint_path)

    def clear(self) -> None:
        """Elimina el archivo de checkpoint tras finalizar exitosamente."""
        if self.checkpoint_path.exists():
            self.checkpoint_path.unlink()
            logger.debug("Checkpoint eliminado: %s", self.checkpoint_path)
