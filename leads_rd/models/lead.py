from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Optional


class EstadoObra(str, Enum):
    """Estados normalizados de avance de obra relevantes para prospección."""

    EN_CONSTRUCCION = "En construcción"
    EN_PLANOS = "En planos"
    PRE_CONSTRUCCION = "Pre-Construcción"
    PRE_VENTA = "Pre-venta"
    OTRO = "Otro"


class PrioridadVenta(str, Enum):
    """Prioridad comercial según etapa constructiva del proyecto."""

    ALTA = "ALTA"
    MEDIA = "MEDIA"
    BAJA = "BAJA"


class ConfianzaEnriquecimiento(str, Enum):
    """Nivel de confiabilidad del RNC / teléfono encontrado."""

    ALTA = "Alta"
    MEDIA = "Media"
    BAJA = "Baja"
    SIN_DATOS = "Sin datos"


@dataclass
class EnrichmentResult:
    """Resultado estructurado del enriquecimiento de una empresa constructora."""

    nombre_normalizado: str
    nombre_original: str
    rnc: str = "Pendiente verificar"
    telefono: str = "Pendiente verificar"
    confianza_rnc: ConfianzaEnriquecimiento = ConfianzaEnriquecimiento.SIN_DATOS
    confianza_telefono: ConfianzaEnriquecimiento = ConfianzaEnriquecimiento.SIN_DATOS
    fuente: str = "No encontrado"
    notas: str = ""


@dataclass
class Lead:
    """Modelo tipado de un proyecto inmobiliario o fideicomiso activo en RD."""

    proyecto: str
    url_proyecto: str
    fuente: str
    ubicacion: str = "Pendiente verificar"
    estado_obra: str = EstadoObra.EN_PLANOS.value
    fecha_entrega: str = "No especificada"
    precio_desde: str = "No especificado"
    constructora: str = "Pendiente verificar"
    fiduciaria: str = "N/A"
    fecha_extraccion: str = field(
        default_factory=lambda: datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    )

    # Campos enriquecidos posteriormente
    rnc: str = "Pendiente verificar"
    telefono: str = "Pendiente verificar"
    prioridad_venta: str = PrioridadVenta.BAJA.value
    termino_busqueda_linkedin: str = ""
    notas_enriquecimiento: str = ""

    # Campos auxiliares para deduplicación
    proyecto_normalizado: Optional[str] = None
    constructora_normalizada: Optional[str] = None

    def __post_init__(self) -> None:
        self.proyecto = self._clean_text(self.proyecto)
        self.constructora = self._clean_text(self.constructora) or "Pendiente verificar"
        self.ubicacion = self._clean_text(self.ubicacion) or "Pendiente verificar"
        self.estado_obra = self._clean_text(self.estado_obra) or EstadoObra.OTRO.value
        self.fecha_entrega = self._clean_text(self.fecha_entrega) or "No especificada"
        self.precio_desde = self._clean_text(self.precio_desde) or "No especificado"
        self.url_proyecto = self.url_proyecto.strip()
        self.fuente = self._clean_text(self.fuente)
        if not self.proyecto:
            raise ValueError("El campo 'proyecto' no puede estar vacío.")
        if not self.url_proyecto:
            raise ValueError("El campo 'url_proyecto' no puede estar vacío.")

    @staticmethod
    def _clean_text(value: Optional[str]) -> str:
        if value is None:
            return ""
        return " ".join(str(value).split()).strip()

    def to_export_dict(self) -> dict[str, str]:
        """Devuelve el diccionario con el orden y nombres exactos de columnas para Excel."""
        return {
            "Prioridad_Venta": self.prioridad_venta,
            "Proyecto": self.proyecto,
            "Constructora": self.constructora,
            "RNC": self.rnc,
            "Telefono": self.telefono,
            "Estado_Obra": self.estado_obra,
            "Ubicacion": self.ubicacion,
            "Precio_Desde": self.precio_desde,
            "Fecha_Entrega": self.fecha_entrega,
            "Termino_Busqueda_LinkedIn": self.termino_busqueda_linkedin,
            "URL_Proyecto": self.url_proyecto,
            "Fuente": self.fuente,
            "Fecha_Extraccion": self.fecha_extraccion,
            "Notas_Enriquecimiento": self.notas_enriquecimiento,
        }

    @classmethod
    def from_dict(cls, data: dict[str, str]) -> "Lead":
        """Reconstruye una instancia Lead desde un diccionario plano (ej. checkpoint CSV)."""
        return cls(
            proyecto=data.get("Proyecto", data.get("proyecto", "Sin nombre")),
            url_proyecto=data.get("URL_Proyecto", data.get("url_proyecto", "")),
            fuente=data.get("Fuente", data.get("fuente", "Desconocida")),
            ubicacion=data.get("Ubicacion", data.get("ubicacion", "Pendiente verificar")),
            estado_obra=data.get("Estado_Obra", data.get("estado_obra", EstadoObra.OTRO.value)),
            fecha_entrega=data.get("Fecha_Entrega", data.get("fecha_entrega", "No especificada")),
            precio_desde=data.get("Precio_Desde", data.get("precio_desde", "No especificado")),
            constructora=data.get("Constructora", data.get("constructora", "Pendiente verificar")),
            fiduciaria=data.get("Fiduciaria", data.get("fiduciaria", "N/A")),
            fecha_extraccion=data.get(
                "Fecha_Extraccion",
                data.get("fecha_extraccion", datetime.now().strftime("%Y-%m-%d %H:%M:%S")),
            ),
            rnc=data.get("RNC", data.get("rnc", "Pendiente verificar")),
            telefono=data.get("Telefono", data.get("telefono", "Pendiente verificar")),
            prioridad_venta=data.get("Prioridad_Venta", data.get("prioridad_venta", PrioridadVenta.BAJA.value)),
            termino_busqueda_linkedin=data.get(
                "Termino_Busqueda_LinkedIn", data.get("termino_busqueda_linkedin", "")
            ),
            notas_enriquecimiento=data.get(
                "Notas_Enriquecimiento", data.get("notas_enriquecimiento", "")
            ),
        )
