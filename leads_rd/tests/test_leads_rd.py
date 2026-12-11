from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

# Asegurar que leads_rd/ esté en sys.path al ejecutar unittest desde la raíz del repo
PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from models.lead import EstadoObra, Lead, PrioridadVenta
from utils.checkpoint import CheckpointManager
from utils.normalizer import (
    build_linkedin_search_terms,
    compute_sales_priority,
    deduplicate_leads,
    extract_rd_phones,
    extract_rnc_candidates,
    normalize_company_name,
    normalize_project_name,
    normalize_project_status,
)
from utils.sheets_exporter import (
    build_formatting_requests,
    build_spreadsheet_create_payload,
)


class TestNormalizerAndLeadLogic(unittest.TestCase):
    """Tests unitarios para normalización, mapeo de estados, extracción y deduplicación."""

    def test_normalize_company_name_strips_legal_and_generic_terms(self) -> None:
        self.assertEqual(normalize_company_name("Constructora Bisonó, S.R.L."), "bisono")
        self.assertEqual(normalize_company_name("ING. PÉREZ & ASOCIADOS S.A."), "perez y asociados")
        self.assertEqual(normalize_company_name("Desarrolladora Horizonte SAS"), "horizonte")
        self.assertEqual(normalize_company_name("Pendiente verificar"), "")

    def test_normalize_project_status_mapping(self) -> None:
        self.assertEqual(normalize_project_status("En Construcción"), EstadoObra.EN_CONSTRUCCION.value)
        self.assertEqual(normalize_project_status("Obra gris / en ejecución"), EstadoObra.EN_CONSTRUCCION.value)
        self.assertEqual(normalize_project_status("Pre-Construcción"), EstadoObra.PRE_CONSTRUCCION.value)
        self.assertEqual(normalize_project_status("En Planos"), EstadoObra.EN_PLANOS.value)
        self.assertEqual(normalize_project_status("Pre-venta"), EstadoObra.PRE_VENTA.value)
        self.assertEqual(normalize_project_status("Fideicomiso Activo"), EstadoObra.EN_PLANOS.value)
        self.assertEqual(normalize_project_status("Entregado / Cerrado"), EstadoObra.OTRO.value)

    def test_compute_sales_priority(self) -> None:
        self.assertEqual(compute_sales_priority("En construcción"), PrioridadVenta.ALTA.value)
        self.assertEqual(compute_sales_priority("En planos"), PrioridadVenta.MEDIA.value)
        self.assertEqual(compute_sales_priority("Pre-Construcción"), PrioridadVenta.MEDIA.value)
        self.assertEqual(compute_sales_priority("Pre-venta"), PrioridadVenta.MEDIA.value)
        self.assertEqual(compute_sales_priority("Otro"), PrioridadVenta.BAJA.value)

    def test_extract_rnc_and_rd_phones(self) -> None:
        sample = (
            "Constructora Ejemplo SRL RNC 1-01-54321-9, oficina principal en Santo Domingo. "
            "Teléfonos: +1 (809) 555-0192 / 829.444.8899."
        )
        rncs = extract_rnc_candidates(sample)
        phones = extract_rd_phones(sample)
        self.assertIn("1-01-54321-9", rncs)
        self.assertEqual(phones, ["809-555-0192", "829-444-8899"])

    def test_deduplicate_leads_exact_and_fuzzy(self) -> None:
        lead_a = Lead(
            proyecto="Torre Mirador Norte",
            constructora="Constructora Bisonó SRL",
            estado_obra="En planos",
            ubicacion="Santo Domingo",
            url_proyecto="https://example.com/a",
            fuente="DRListings",
        )
        lead_b = Lead(
            proyecto="Residencial Mirador Norte",
            constructora="Bisonó S.R.L.",
            estado_obra="En construcción",
            ubicacion="Distrito Nacional, Mirador Norte",
            rnc="1-01-12345-6",
            telefono="809-555-1234",
            url_proyecto="https://example.com/b",
            fuente="Fiduciaria Popular",
        )
        lead_c = Lead(
            proyecto="Villas del Este",
            constructora="Grupo Caribe SA",
            estado_obra="Pre-venta",
            ubicacion="Punta Cana",
            url_proyecto="https://example.com/c",
            fuente="DRListings",
        )

        result = deduplicate_leads([lead_a, lead_b, lead_c], enable_fuzzy=True, fuzzy_threshold=85)
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0].rnc, "1-01-12345-6")
        self.assertEqual(result[1].proyecto, "Villas del Este")

    def test_linkedin_search_terms(self) -> None:
        terms = build_linkedin_search_terms("Constructora Estrella")
        self.assertIn("Gerente de Compras Constructora Estrella", terms)
        self.assertIn("Director de Proyectos Constructora Estrella", terms)
        self.assertIn("República Dominicana", terms)

    def test_checkpoint_save_and_load(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            ckpt_file = Path(tmpdir) / "checkpoint.csv"
            mgr = CheckpointManager(ckpt_file, interval=25)
            lead = Lead(
                proyecto="Torre Central",
                constructora="Constructora Alfa",
                estado_obra="En construcción",
                ubicacion="Santiago",
                url_proyecto="https://example.com/torre-central",
                fuente="DRListings",
            )
            mgr.save([lead])
            self.assertTrue(mgr.exists())
            loaded = mgr.load()
            self.assertEqual(len(loaded), 1)
            self.assertEqual(loaded[0].proyecto, "Torre Central")
            self.assertEqual(mgr.get_processed_urls(), {"https://example.com/torre-central"})

    def test_normalize_project_name(self) -> None:
        self.assertEqual(normalize_project_name("Residencial Torre Álamo II"), "alamo ii")

    def test_google_sheets_payload_builders(self) -> None:
        payload = build_spreadsheet_create_payload("Leads_Obras_Activas_RD_2026-12-11")
        self.assertEqual(payload["properties"]["title"], "Leads_Obras_Activas_RD_2026-12-11")
        self.assertEqual(payload["sheets"][0]["properties"]["gridProperties"]["frozenRowCount"], 1)
        reqs = build_formatting_requests(sheet_id=0, row_count=15, col_count=14)
        self.assertEqual(len(reqs), 3)
        self.assertIn("repeatCell", reqs[0])
        self.assertIn("setBasicFilter", reqs[1])


if __name__ == "__main__":
    unittest.main()
