import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  FolderTree,
  Play,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { DominicanMapExplorer } from './components/DominicanMapExplorer';
import { GoogleSheetsWorkspace } from './components/GoogleSheetsWorkspace';

interface ProjectFileEntry {
  path: string;
  name: string;
  folder: string;
  size: number;
  ext: string;
}

interface TestResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

type ActiveTab = 'mapa' | 'sheets' | 'explorador' | 'arquitectura' | 'pruebas';

const EXCEL_SCHEMA = [
  { col: 'Prioridad_Venta', type: 'ALTA / MEDIA / BAJA', desc: 'ALTA en construcción, MEDIA en planos o pre-venta' },
  { col: 'Proyecto', type: 'Texto', desc: 'Nombre normalizado del desarrollo inmobiliario o fideicomiso' },
  { col: 'Constructora', type: 'Texto', desc: 'Constructora, promotora o desarrollador identificado' },
  { col: 'RNC', type: '9 u 11 dígitos', desc: 'Asignado solo con confianza Alta; de lo contrario Pendiente verificar' },
  { col: 'Telefono', type: '809 / 829 / 849', desc: 'Contacto comercial directo verificado en catálogo o búsqueda' },
  { col: 'Estado_Obra', type: 'Enum', desc: 'En construcción, En planos, Pre-Construcción o Pre-venta' },
  { col: 'Ubicacion', type: 'Texto', desc: 'Ciudad y sector en República Dominicana' },
  { col: 'Precio_Desde', type: 'Texto', desc: 'Precio base publicado por el portal' },
  { col: 'Fecha_Entrega', type: 'Texto', desc: 'Fecha estimada de entrega si existe en ficha' },
  { col: 'Termino_Busqueda_LinkedIn', type: 'Texto', desc: 'Consultas para Gerente de Compras y Director de Proyectos' },
  { col: 'URL_Proyecto', type: 'Hipervínculo', desc: 'Enlace directo clicable en Excel' },
  { col: 'Fuente', type: 'Texto', desc: 'DRListings, Fiduciaria Popular u otra fuente extendida' },
  { col: 'Fecha_Extraccion', type: 'Timestamp', desc: 'Fecha y hora exacta de extracción' },
  { col: 'Notas_Enriquecimiento', type: 'Texto', desc: 'Evidencia parcial encontrada cuando la confianza es Media o Baja' },
];

const ARCHITECTURE_MODULES = [
  {
    index: '01',
    title: 'Portales Inmobiliarios',
    file: 'scrapers/base.py · scrapers/drlistings.py',
    summary:
      'Clase abstracta PortalInmobiliarioScraper con verificación robots.txt, rate limiting aleatorio (1.8s–3.5s), reintentos tenacity con backoff exponencial y paginación robusta para DRListings.',
  },
  {
    index: '02',
    title: 'Fideicomisos Activos',
    file: 'scrapers/fiduciaria_popular.py',
    summary:
      'FiduciariaBaseScraper extensible a Banreservas, BHD o Universal. FiduciariaPopularScraper filtra fideicomisos vigentes y normaliza la etapa hacia En planos o En construcción.',
  },
  {
    index: '03',
    title: 'Enriquecimiento RNC y Teléfono RD',
    file: 'enrichment/enriquecedor_rd.py',
    summary:
      'Normaliza razones sociales (SRL, SA, SAS, ING.), prioriza data/constructoras_conocidas_rd.csv y ejecuta búsquedas controladas sin fabricar datos ante baja confianza.',
  },
  {
    index: '04',
    title: 'Consolidación, Deduplicación y Excel',
    file: 'utils/exporter.py · utils/checkpoint.py',
    summary:
      'Unifica registros en pandas, deduplica por proyecto y constructora con fuzzy matching, guarda checkpoints cada 25 obras y exporta Excel formateado con openpyxl.',
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('sheets');
  const [quotaExceeded, setQuotaExceeded] = useState<boolean>(false);
  const [files, setFiles] = useState<ProjectFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('leads_rd.py');
  const [fileContent, setFileContent] = useState<string>('');
  const [fileSize, setFileSize] = useState<number>(0);
  const [loadingTree, setLoadingTree] = useState<boolean>(true);
  const [loadingFile, setLoadingFile] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [testRunning, setTestRunning] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingTree(true);
    fetch('/api/project/tree')
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        const list: ProjectFileEntry[] = data.files || [];
        setFiles(list);
        if (list.length > 0 && !list.some((f) => f.path === selectedPath)) {
          setSelectedPath(list[0].path);
        }
      })
      .catch(() => {
        if (active) setErrorMsg('No se pudo cargar la estructura de archivos de leads_rd.');
      })
      .finally(() => {
        if (active) setLoadingTree(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    let active = true;
    setLoadingFile(true);
    fetch(`/api/project/file?path=${encodeURIComponent(selectedPath)}`)
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.content !== undefined) {
          setFileContent(data.content);
          setFileSize(data.size || 0);
          setErrorMsg('');
        } else {
          setErrorMsg(data.error || 'Error leyendo archivo');
        }
      })
      .catch(() => {
        if (active) setErrorMsg('Error de red al leer el archivo.');
      })
      .finally(() => {
        if (active) setLoadingFile(false);
      });
    return () => {
      active = false;
    };
  }, [selectedPath]);

  const groupedFiles = useMemo(() => {
    const groups = new Map<string, ProjectFileEntry[]>();
    for (const file of files) {
      const existing = groups.get(file.folder) || [];
      existing.push(file);
      groups.set(file.folder, existing);
    }
    return Array.from(groups.entries());
  }, [files]);

  const codeLines = useMemo(() => fileContent.split('\n'), [fileContent]);

  async function handleCopy() {
    if (!fileContent) return;
    await navigator.clipboard.writeText(fileContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleRunTests() {
    setTestRunning(true);
    setActiveTab('pruebas');
    try {
      const res = await fetch('/api/project/test', { method: 'POST' });
      const data: TestResult = await res.json();
      setTestResult(data);
    } catch {
      setTestResult({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'No se pudo contactar al servidor para ejecutar unittest.',
        durationMs: 0,
      });
    } finally {
      setTestRunning(false);
    }
  }

  function handleDownloadZip() {
    window.location.href = '/api/project/download';
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Top Bar Contract: exactamente 3 zonas separadas por gap-8 */}
      <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-8 sticky top-0 z-20">
        <a
          href="#mapa"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('mapa');
          }}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          Leads Obras Activas RD
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setActiveTab('mapa')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'mapa'
                ? 'text-slate-900 border-b-2 border-teal-700'
                : 'hover:text-slate-900'
            }`}
          >
            Mapa RD
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sheets')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'sheets'
                ? 'text-slate-900 border-b-2 border-teal-700'
                : 'hover:text-slate-900'
            }`}
          >
            Sheets
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('explorador')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'explorador'
                ? 'text-slate-900 border-b-2 border-teal-700'
                : 'hover:text-slate-900'
            }`}
          >
            Explorador
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('arquitectura')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'arquitectura'
                ? 'text-slate-900 border-b-2 border-teal-700'
                : 'hover:text-slate-900'
            }`}
          >
            Arquitectura
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pruebas')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'pruebas'
                ? 'text-slate-900 border-b-2 border-teal-700'
                : 'hover:text-slate-900'
            }`}
          >
            Pruebas
          </button>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={handleDownloadZip}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Descargar Proyecto (.zip)
          </button>
        </div>
      </header>

      {/* Navegación compacta para pantallas pequeñas */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {(['mapa', 'sheets', 'explorador', 'arquitectura', 'pruebas'] as ActiveTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap shrink-0 ${
              activeTab === tab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {tab === 'mapa' ? 'Mapa RD' : tab === 'sheets' ? 'Sheets' : tab}
          </button>
        ))}
      </div>

      <div className="flex-1 flex flex-col lg:flex-row max-w-[1440px] w-full mx-auto">
        {/* Sidebar de archivos reales del proyecto */}
        <aside className="w-full lg:w-[270px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 p-4 flex flex-col gap-5">
          <div>
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500 mb-3">
              <span className="inline-flex items-center gap-1.5">
                <FolderTree className="w-3.5 h-3.5" aria-hidden="true" />
                Estructura leads_rd/
              </span>
              <span className="font-mono tabular-nums">{files.length} archivos</span>
            </div>

            {loadingTree ? (
              <div className="space-y-2">
                <div className="h-7 bg-slate-100 rounded animate-pulse" />
                <div className="h-7 bg-slate-100 rounded animate-pulse" />
                <div className="h-7 bg-slate-100 rounded animate-pulse" />
              </div>
            ) : (
              <div className="space-y-4">
                {groupedFiles.map(([folder, folderFiles]) => (
                  <div key={folder}>
                    <div className="text-xs font-semibold text-slate-400 px-2 mb-1">{folder}</div>
                    <ul className="space-y-0.5">
                      {folderFiles.map((file) => {
                        const isSelected = activeTab === 'explorador' && selectedPath === file.path;
                        return (
                          <li key={file.path}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedPath(file.path);
                                setActiveTab('explorador');
                              }}
                              className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-teal-50 text-teal-900 font-semibold'
                                  : 'text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <span className="truncate font-mono">{file.name}</span>
                              <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                                {(file.size / 1024).toFixed(1)}k
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200 space-y-2.5">
            <div className="text-xs font-semibold text-slate-700">Verificación rápida</div>
            <button
              type="button"
              onClick={handleRunTests}
              disabled={testRunning}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors cursor-pointer disabled:opacity-60"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              {testRunning ? 'Ejecutando pruebas...' : 'Ejecutar Tests Python'}
            </button>
            <p className="text-xs text-slate-500 leading-relaxed">
              Python 3.11+ · Playwright · BeautifulSoup4 · pandas · openpyxl · tenacity
            </p>
          </div>
        </aside>

        {/* Área de contenido principal */}
        <main className="flex-1 min-w-0 p-6 lg:p-8 space-y-6">
          {/* Resumen contextual limpio sin píldoras */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
            <div>
              <p className="text-xs font-medium text-teal-800">
                República Dominicana · Sector Construcción e Ingeniería Geotécnica
              </p>
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-1 text-balance">
                Automatización de Prospección y Enriquecimiento B2B
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1.5">
                <span>Portales inmobiliarios y fiduciarias</span>
                <span aria-hidden="true">·</span>
                <span>Lookup local CSV + búsqueda controlada RNC</span>
                <span aria-hidden="true">·</span>
                <span>Excel formateado listo para ventas</span>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
              {errorMsg}
            </div>
          )}

          {activeTab === 'mapa' && <DominicanMapExplorer />}

          {activeTab === 'sheets' && <GoogleSheetsWorkspace />}

          {activeTab === 'explorador' && (
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/70">
                <div className="flex items-center gap-2 text-xs text-slate-600 min-w-0">
                  <FileCode2 className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                  <span className="font-mono font-medium text-slate-900 truncate">
                    leads_rd/{selectedPath}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {codeLines.length} líneas
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {fileSize} bytes
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      Copiar código
                    </>
                  )}
                </button>
              </div>

              {loadingFile ? (
                <div className="p-6 space-y-2">
                  <div className="h-4 bg-slate-100 rounded w-3/4 animate-pulse" />
                  <div className="h-4 bg-slate-100 rounded w-1/2 animate-pulse" />
                  <div className="h-4 bg-slate-100 rounded w-5/6 animate-pulse" />
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[640px] overflow-y-auto bg-slate-950 text-slate-100 p-4 text-xs leading-relaxed font-mono">
                  <table className="w-full border-collapse">
                    <tbody>
                      {codeLines.map((line, idx) => (
                        <tr key={idx} className="hover:bg-slate-900/70">
                          <td className="select-none pr-4 text-right text-slate-500 tabular-nums w-10 align-top">
                            {idx + 1}
                          </td>
                          <td className="whitespace-pre text-slate-100">{line || ' '}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === 'arquitectura' && (
            <div className="space-y-8">
              <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {ARCHITECTURE_MODULES.map((mod) => (
                  <div
                    key={mod.index}
                    className="bg-white border border-slate-200 rounded-lg p-5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="font-mono font-semibold text-teal-800">{mod.index}.</span>
                      <span className="font-mono truncate">{mod.file}</span>
                    </div>
                    <h2 className="text-base font-semibold text-slate-900">{mod.title}</h2>
                    <p className="text-sm text-slate-600 leading-relaxed">{mod.summary}</p>
                  </div>
                ))}
              </section>

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-base font-semibold text-slate-900">
                    Esquema de Exportación Excel (data/output/Leads_Obras_Activas_RD_YYYY-MM-DD.xlsx)
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Orden exacto de columnas con encabezado congelado, filtros automáticos y semaforización por prioridad.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2.5 px-4 font-semibold w-12 tabular-nums">#</th>
                        <th className="py-2.5 px-4 font-semibold">Columna</th>
                        <th className="py-2.5 px-4 font-semibold">Formato</th>
                        <th className="py-2.5 px-4 font-semibold">Regla de negocio</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {EXCEL_SCHEMA.map((row, idx) => (
                        <tr key={row.col} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-4 font-mono font-medium text-slate-900">
                            {row.col}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{row.type}</td>
                          <td className="py-2.5 px-4 text-slate-600">{row.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
                <h2 className="text-base font-semibold text-slate-900">
                  Ejecución en Un Solo Clic
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="border border-slate-200 rounded-md p-4 space-y-2">
                    <div className="font-semibold text-slate-900">Windows (ejecutar_leads.bat)</div>
                    <p className="text-slate-600 leading-relaxed">
                      Crea automáticamente <code className="font-mono">.venv</code>, instala{' '}
                      <code className="font-mono">requirements.txt</code>, descarga Chromium para Playwright, ejecuta{' '}
                      <code className="font-mono">leads_rd.py</code> y abre el Excel final con{' '}
                      <code className="font-mono">os.startfile</code>.
                    </p>
                    <pre className="bg-slate-950 text-slate-100 p-3 rounded font-mono overflow-x-auto">
                      ejecutar_leads.bat
                    </pre>
                  </div>

                  <div className="border border-slate-200 rounded-md p-4 space-y-2">
                    <div className="font-semibold text-slate-900">Linux / macOS (ejecutar_leads.sh)</div>
                    <p className="text-slate-600 leading-relaxed">
                      Configura el entorno virtual en <code className="font-mono">.venv</code>, verifica dependencias y abre el Excel mediante{' '}
                      <code className="font-mono">xdg-open</code> o <code className="font-mono">open</code>.
                    </p>
                    <pre className="bg-slate-950 text-slate-100 p-3 rounded font-mono overflow-x-auto">
                      chmod +x ejecutar_leads.sh && ./ejecutar_leads.sh
                    </pre>
                  </div>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
                <h2 className="text-base font-semibold text-slate-900">Modos de Prueba y Control CLI</h2>
                <div className="space-y-2 text-xs font-mono bg-slate-950 text-slate-100 p-4 rounded-md overflow-x-auto">
                  <div className="flex items-center gap-2">
                    <ChevronRight className="w-3.5 h-3.5 text-teal-400 shrink-0" aria-hidden="true" />
                    <span>python leads_rd.py --dry-run</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <ChevronRight className="w-3.5 h-3.5 text-teal-400 shrink-0" aria-hidden="true" />
                    <span>python leads_rd.py --max-projects 15 --open-excel</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <ChevronRight className="w-3.5 h-3.5 text-teal-400 shrink-0" aria-hidden="true" />
                    <span>python leads_rd.py --auto-resume --debug</span>
                  </div>
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg p-6 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Cumplimiento Ético y Ley No. 172-13 (República Dominicana)
                  </h2>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    El pipeline respeta <code className="font-mono">robots.txt</code>, aplica pausas aleatorias entre solicitudes y nunca fabrica RNCs ni teléfonos sin evidencia verificable. Su uso está destinado estrictamente a prospección B2B legítima conforme a la Ley 172-13 de Protección de Datos y los Términos de Servicio de cada portal.
                  </p>
                </div>
              </section>
            </div>
          )}

          {activeTab === 'pruebas' && (
            <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Verificación en Vivo del Código Python
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Ejecuta <code className="font-mono">python3 -m compileall</code> y{' '}
                    <code className="font-mono">unittest discover -s leads_rd/tests -v</code> en el servidor.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRunTests}
                  disabled={testRunning}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  {testRunning ? 'Ejecutando...' : 'Ejecutar Suite Unitaria'}
                </button>
              </div>

              {!testResult ? (
                <div className="py-10 text-center space-y-2">
                  <Terminal className="w-7 h-7 text-slate-400 mx-auto" aria-hidden="true" />
                  <p className="text-sm text-slate-600">
                    Presiona «Ejecutar Suite Unitaria» para validar normalización de empresas RD, estados de obra, regex de RNC/teléfonos, deduplicación y checkpoints.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span
                      className={`font-semibold ${
                        testResult.ok ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      Estado: {testResult.ok ? 'Todas las pruebas pasaron (Exit 0)' : `Falló (Exit ${testResult.exitCode})`}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500">
                      Duración: {testResult.durationMs} ms
                    </span>
                  </div>
                  <pre className="bg-slate-950 text-slate-100 p-4 rounded-lg text-xs font-mono overflow-x-auto whitespace-pre-wrap leading-relaxed">
                    {[testResult.stdout, testResult.stderr].filter(Boolean).join('\n')}
                  </pre>
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
