# Leads Obras Activas RD

Sistema modular de automatización de prospección B2B y web scraping ético para el sector de la construcción, ingeniería civil y control geotécnico/ambiental en República Dominicana (soluciones tipo muros en tierra armada, gaviones, control de erosión, drenaje y estabilización de taludes).

---

## Arquitectura del Proyecto

```text
leads_rd/
├── leads_rd.py                 # Punto de entrada principal (CLI + orquestador)
├── config.yaml                 # URLs, selectores CSS/XPath, delays, límites
├── .env.example                # Variables de entorno opcionales
├── requirements.txt            # Dependencias Python
├── ejecutar_leads.bat          # Lanzador de 1 clic para Windows
├── ejecutar_leads.sh           # Lanzador de 1 clic para Linux/macOS
├── data/
│   ├── constructoras_conocidas_rd.csv  # Catálogo local editable (fuente prioritaria)
│   ├── checkpoint_leads_rd.csv         # Checkpoint incremental (cada 25 proyectos)
│   ├── logs/                           # Bitácora rotativa de ejecución
│   └── output/                         # Reportes Excel generados
├── scrapers/
│   ├── base.py                 # PortalInmobiliarioScraper (ABC extensible)
│   ├── drlistings.py           # DRListingsScraper
│   └── fiduciaria_popular.py   # FiduciariaBaseScraper + FiduciariaPopularScraper
├── enrichment/
│   └── enriquecedor_rd.py      # EnriquecedorEmpresaRD (CSV local + búsqueda controlada)
├── models/
│   └── lead.py                 # Dataclasses tipadas y esquema de exportación
├── utils/
│   ├── checkpoint.py           # Guardado atómico y reanudación
│   ├── exporter.py             # Consolidación pandas + Excel formateado openpyxl
│   ├── logger.py               # Logging estructurado consola + archivo
│   └── normalizer.py           # Normalización RD, prioridades y deduplicación
└── tests/
    └── test_leads_rd.py        # Pruebas unitarias
```

---

## Requisitos Previos

- **Python ≥ 3.11**
- Conexión a internet para instalar dependencias, descargar Chromium (Playwright) y consultar los portales configurados.

---

## Ejecución en Un Solo Clic

### Windows
1. Haz doble clic sobre `ejecutar_leads.bat`.
2. El script creará automáticamente el entorno virtual `.venv`, instalará `requirements.txt`, descargará Chromium la primera vez, ejecutará el pipeline completo y abrirá el Excel generado en `data/output/Leads_Obras_Activas_RD_YYYY-MM-DD.xlsx`.

### Linux / macOS
```bash
chmod +x ejecutar_leads.sh
./ejecutar_leads.sh
```

---

## Uso Avanzado por Línea de Comandos (CLI)

Activa el entorno virtual y ejecuta `leads_rd.py` con las banderas que necesites:

```bash
# Modo prueba rápida: verifica conectividad y selectores sin extracción masiva
python leads_rd.py --dry-run

# Limitar a 10 proyectos para validar cambios
python leads_rd.py --max-projects 10 --open-excel

# Ignorar checkpoint previo y comenzar desde cero
python leads_rd.py --no-resume

# Reanudar automáticamente sin pregunta interactiva y activar logs DEBUG
python leads_rd.py --auto-resume --debug

# Crear automáticamente un archivo en Google Sheets al finalizar la ejecución
python leads_rd.py --open-excel --sheets-token "TU_ACCESS_TOKEN_OAUTH"
```

---

## Cómo Actualizar Selectores y Configuración (`config.yaml`)

Si algún portal modifica su estructura HTML, **no es necesario editar el código Python**:

1. Abre `config.yaml`.
2. Ubica el portal bajo `portals.drlistings.selectors` o `portals.fiduciaria_popular.selectors`.
3. Ajusta el selector CSS correspondiente (se soportan múltiples selectores separados por coma como fallback, por ejemplo: `".project-card, .listing-card, article.project"`).
4. Ejecuta `python leads_rd.py --dry-run --debug` para verificar cuántas tarjetas detecta el nuevo selector.

---

## Cómo Agregar Nuevos Portales o Fiduciarias

1. Crea un archivo en `scrapers/`, por ejemplo `scrapers/fiduciaria_banreservas.py`.
2. Hereda de `FiduciariaBaseScraper` (para fiduciarias) o de `PortalInmobiliarioScraper` (para portales inmobiliarios).
3. Implementa los métodos abstractos:
   - `get_project_list_urls(max_pages=None)`
   - `parse_project_card(html)`
   - `parse_project_detail(url, preliminary_data=None)`
4. Añade la configuración de URLs y selectores en `config.yaml` bajo `portals.<nuevo_portal>`.
5. Registra la instancia en `leads_rd.py`.

---

## Catálogo Local de Constructoras (`data/constructoras_conocidas_rd.csv`)

El enriquecedor consulta primero este archivo editable antes de realizar búsquedas web. Sus columnas son:

```csv
nombre_normalizado,nombre_original,rnc,telefono,fuente,fecha_actualizacion,confianza
```

- Si `confianza` es `Alta`, el sistema asigna directamente el `rnc` y `telefono` sin consumir búsquedas externas.
- Si no existe o la confianza es `Media`/`Baja`, realiza búsquedas controladas. Cuando la evidencia no es concluyente, conserva `"Pendiente verificar"` y documenta las pistas en `Notas_Enriquecimiento` (nunca inventa datos).

---

## Pruebas Unitarias

Ejecuta las pruebas unitarias con:

```bash
python3 -m unittest discover -s tests -v
```

---

## Consideraciones Legales, Éticas y Cumplimiento (República Dominicana)

1. **Propósito B2B Legítimo:** Esta herramienta está diseñada exclusivamente para prospección comercial B2B sobre proyectos públicos de construcción y desarrollo inmobiliario.
2. **Legislación Dominicana (Ley No. 172-13):** El uso, almacenamiento y tratamiento de cualquier dato de contacto obtenido debe cumplir estrictamente la **Ley Orgánica sobre Protección de Datos de Carácter Personal No. 172-13** de la República Dominicana y normativas vigentes. Evite almacenar datos personales privados no vinculados a actividad empresarial pública.
3. **Términos de Servicio y Scraping Ético:** El sistema verifica `robots.txt` cuando está habilitado (`respect_robots_txt: true`) y aplica pausas aleatorias entre solicitudes (`1.8s – 3.5s`). Es responsabilidad del operador verificar y respetar los Términos de Servicio de cada sitio web antes de ejecutar extracciones recurrentes.
4. **Veracidad de Datos:** El enriquecedor nunca fabrica ni asume RNCs o teléfonos sin evidencia verificable. Valide siempre los registros marcados como `"Pendiente verificar"` ante la DGII o canales oficiales antes de realizar contacto comercial.
