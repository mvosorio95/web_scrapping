import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Check,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import {
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from '../services/googleAuth';

interface DriveSpreadsheetFile {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

interface SheetTabInfo {
  sheetId: number;
  title: string;
}

interface PendingMutation {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

interface LoadedLeadsDataset {
  filename: string;
  headers: string[];
  rows: string[][];
}

const LEADS_RD_HEADERS = [
  'Prioridad_Venta',
  'Proyecto',
  'Constructora',
  'RNC',
  'Telefono',
  'Estado_Obra',
  'Ubicacion',
  'Precio_Desde',
  'Fecha_Entrega',
  'Termino_Busqueda_LinkedIn',
  'URL_Proyecto',
  'Fuente',
  'Fecha_Extraccion',
  'Notas_Enriquecimiento',
];

function parseCsvText(text: string): { headers: string[]; rows: string[][] } {
  const clean = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };
  return { headers: nonEmpty[0], rows: nonEmpty.slice(1) };
}

export function GoogleSheetsWorkspace() {
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [spreadsheets, setSpreadsheets] = useState<DriveSpreadsheetFile[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [selectedFile, setSelectedFile] = useState<DriveSpreadsheetFile | null>(null);
  const [sheetTabs, setSheetTabs] = useState<SheetTabInfo[]>([]);
  const [activeTabTitle, setActiveTabTitle] = useState<string>('');
  const [rows, setRows] = useState<string[][]>([]);
  const [loadingSheet, setLoadingSheet] = useState(false);

  const [newSheetTitle, setNewSheetTitle] = useState('Leads_Obras_Activas_RD');
  const [creatingSheet, setCreatingSheet] = useState(false);

  const [leadsDataset, setLeadsDataset] = useState<LoadedLeadsDataset | null>(null);
  const [generatedSheetUrl, setGeneratedSheetUrl] = useState<string>('');
  const [copiedCli, setCopiedCli] = useState(false);

  const [showAddRowForm, setShowAddRowForm] = useState(false);
  const [newRowProyecto, setNewRowProyecto] = useState('');
  const [newRowConstructora, setNewRowConstructora] = useState('');
  const [newRowRnc, setNewRowRnc] = useState('Pendiente verificar');
  const [newRowTel, setNewRowTel] = useState('Pendiente verificar');
  const [newRowEstado, setNewRowEstado] = useState('En construcción');
  const [newRowUbicacion, setNewRowUbicacion] = useState('');
  const [newRowUrl, setNewRowUrl] = useState('');

  const [pendingMutation, setPendingMutation] = useState<PendingMutation | null>(null);
  const [mutating, setMutating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const loadLatestLeadsFromServer = useCallback(async () => {
    try {
      const res = await fetch('/api/leads/latest');
      if (!res.ok) return;
      const data = await res.json();
      if (data.available && data.headers?.length > 0) {
        setLeadsDataset({
          filename: data.filename || 'Leads_Obras_Activas_RD.csv',
          headers: data.headers,
          rows: data.rows || [],
        });
      }
    } catch {
      // Silencioso si todavía no hay corrida local en el servidor
    }
  }, []);

  const loadSpreadsheets = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setLoadingFiles(true);
    setErrorMsg('');
    try {
      const q = encodeURIComponent(
        "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"
      );
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,webViewLink)&orderBy=modifiedTime%20desc&pageSize=30`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        setNeedsAuth(true);
        return;
      }
      if (!res.ok) {
        throw new Error(`Drive API respondió con HTTP ${res.status}`);
      }
      const data = await res.json();
      setSpreadsheets(data.files || []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudieron listar las hojas de cálculo.'
      );
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void loadLatestLeadsFromServer();
    const unsub = initAuth(
      (authedUser) => {
        setUser(authedUser);
        setNeedsAuth(false);
        void loadSpreadsheets();
      },
      () => {
        setUser(null);
        setNeedsAuth(true);
      }
    );
    return () => unsub();
  }, [loadSpreadsheets, loadLatestLeadsFromServer]);

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setErrorMsg('');
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setNeedsAuth(false);
        await loadSpreadsheets();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    setNeedsAuth(true);
    setSpreadsheets([]);
    setSelectedFile(null);
    setSheetTabs([]);
    setRows([]);
    setGeneratedSheetUrl('');
  };

  const loadSheetValues = useCallback(async (spreadsheetId: string, tabTitle: string) => {
    const token = await getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setLoadingSheet(true);
    setErrorMsg('');
    try {
      const range = encodeURIComponent(`'${tabTitle}'!A1:N200`);
      const res = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.status === 401) {
        setNeedsAuth(true);
        return;
      }
      if (!res.ok) {
        throw new Error(`Sheets API respondió con HTTP ${res.status}`);
      }
      const data = await res.json();
      setRows(data.values || []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudieron leer las filas de la hoja.'
      );
    } finally {
      setLoadingSheet(false);
    }
  }, []);

  const handleSelectSpreadsheet = async (file: DriveSpreadsheetFile) => {
    const token = await getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setSelectedFile(file);
    setLoadingSheet(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      // Consultar metadatos primero para descubrir el nombre real de cada pestaña
      const metaRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${file.id}?fields=properties.title,sheets.properties(sheetId,title)`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (metaRes.status === 401) {
        setNeedsAuth(true);
        return;
      }
      if (!metaRes.ok) {
        throw new Error(`Error leyendo metadatos de hoja (HTTP ${metaRes.status})`);
      }

      const meta = await metaRes.json();
      const tabs: SheetTabInfo[] = (meta.sheets || []).map(
        (s: { properties: { sheetId: number; title: string } }) => ({
          sheetId: s.properties.sheetId,
          title: s.properties.title,
        })
      );
      setSheetTabs(tabs);

      if (tabs.length > 0) {
        setActiveTabTitle(tabs[0].title);
        await loadSheetValues(file.id, tabs[0].title);
      } else {
        setActiveTabTitle('');
        setRows([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error abriendo la hoja de cálculo.');
      setLoadingSheet(false);
    }
  };

  const handleCsvFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const parsed = parseCsvText(text);
      if (parsed.headers.length === 0) {
        setErrorMsg('El archivo CSV seleccionado no contiene encabezados ni filas.');
        return;
      }
      setLeadsDataset({
        filename: file.name,
        headers: parsed.headers,
        rows: parsed.rows,
      });
      setErrorMsg('');
      setSuccessMsg(
        `Archivo "${file.name}" cargado (${parsed.rows.length} resultados listos para exportar a Google Sheets).`
      );
    };
    reader.readAsText(file, 'utf-8');
  };

  const requestExportDatasetToSheets = () => {
    if (!leadsDataset) return;
    const today = new Date().toISOString().slice(0, 10);
    const sheetTitle = `Leads_Obras_Activas_RD_${today}`;

    setPendingMutation({
      title: 'Exportar resultados completos a Google Sheets',
      description: `Se creará un nuevo archivo en tu Google Drive llamado "${sheetTitle}" con ${leadsDataset.rows.length} registros provenientes de "${leadsDataset.filename}", encabezado congelado y filtros automáticos.`,
      confirmLabel: 'Crear Google Sheet ahora',
      onConfirm: async () => {
        const token = await getAccessToken();
        if (!token) {
          setNeedsAuth(true);
          return;
        }

        const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            properties: { title: sheetTitle },
            sheets: [
              {
                properties: {
                  title: 'Leads_Obras_RD',
                  gridProperties: { frozenRowCount: 1 },
                },
              },
            ],
          }),
        });
        if (!createRes.ok) {
          throw new Error(`No se pudo crear el Google Sheet (HTTP ${createRes.status})`);
        }
        const created = await createRes.json();
        const spreadsheetId: string = created.spreadsheetId;
        const sheetId: number = created.sheets[0].properties.sheetId;
        const spreadsheetUrl: string =
          created.spreadsheetUrl ||
          `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

        const allValues = [leadsDataset.headers, ...leadsDataset.rows];
        const range = encodeURIComponent("'Leads_Obras_RD'!A1");
        const writeRes = await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}?valueInputOption=USER_ENTERED`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ values: allValues }),
          }
        );
        if (!writeRes.ok) {
          throw new Error(`Error escribiendo resultados en Sheets (HTTP ${writeRes.status})`);
        }

        await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              requests: [
                {
                  repeatCell: {
                    range: {
                      sheetId,
                      startRowIndex: 0,
                      endRowIndex: 1,
                      startColumnIndex: 0,
                      endColumnIndex: leadsDataset.headers.length,
                    },
                    cell: {
                      userEnteredFormat: {
                        backgroundColor: { red: 0.06, green: 0.09, blue: 0.16 },
                        horizontalAlignment: 'CENTER',
                        textFormat: {
                          foregroundColor: { red: 1, green: 1, blue: 1 },
                          bold: true,
                          fontSize: 10,
                        },
                      },
                    },
                    fields:
                      'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)',
                  },
                },
                {
                  setBasicFilter: {
                    filter: {
                      range: {
                        sheetId,
                        startRowIndex: 0,
                        endRowIndex: Math.max(1, allValues.length),
                        startColumnIndex: 0,
                        endColumnIndex: leadsDataset.headers.length,
                      },
                    },
                  },
                },
                {
                  autoResizeDimensions: {
                    dimensions: {
                      sheetId,
                      dimension: 'COLUMNS',
                      startIndex: 0,
                      endIndex: leadsDataset.headers.length,
                    },
                  },
                },
              ],
            }),
          }
        );

        setGeneratedSheetUrl(spreadsheetUrl);
        setSuccessMsg(
          `Google Sheet "${sheetTitle}" generado con ${leadsDataset.rows.length} resultados.`
        );
        await loadSpreadsheets();
        await handleSelectSpreadsheet({
          id: spreadsheetId,
          name: sheetTitle,
          webViewLink: spreadsheetUrl,
        });
      },
    });
  };

  const handleCopyCliWithToken = async () => {
    const token = await getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    const cmd = `python leads_rd.py --open-excel --sheets-token "${token}"`;
    await navigator.clipboard.writeText(cmd);
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 2000);
  };

  const handleCreateLeadsSpreadsheet = async (e: FormEvent) => {
    e.preventDefault();
    const title = newSheetTitle.trim() || 'Leads_Obras_Activas_RD';
    const token = await getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      return;
    }

    setCreatingSheet(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          properties: { title },
          sheets: [
            {
              properties: {
                title: 'Leads_Obras_RD',
                gridProperties: { frozenRowCount: 1 },
              },
            },
          ],
        }),
      });
      if (!createRes.ok) {
        throw new Error(`No se pudo crear la hoja (HTTP ${createRes.status})`);
      }
      const created = await createRes.json();
      const spreadsheetId: string = created.spreadsheetId;

      const range = encodeURIComponent("'Leads_Obras_RD'!A1:N1");
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: [LEADS_RD_HEADERS] }),
        }
      );

      setGeneratedSheetUrl(
        created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
      );
      setSuccessMsg(`Hoja "${title}" creada con el esquema de 14 columnas.`);
      await loadSpreadsheets();
      await handleSelectSpreadsheet({
        id: spreadsheetId,
        name: title,
        webViewLink: created.spreadsheetUrl,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error creando hoja en Google Sheets.');
    } finally {
      setCreatingSheet(false);
    }
  };

  const requestAppendRow = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !activeTabTitle || !newRowProyecto.trim()) return;

    const priority =
      newRowEstado === 'En construcción'
        ? 'ALTA'
        : newRowEstado === 'Otro'
          ? 'BAJA'
          : 'MEDIA';
    const constructora = newRowConstructora.trim() || 'Pendiente verificar';
    const linkedinQuery =
      constructora !== 'Pendiente verificar'
        ? `Gerente de Compras ${constructora} | Director de Proyectos ${constructora}`
        : 'Pendiente verificar constructora';

    const rowValues = [
      priority,
      newRowProyecto.trim(),
      constructora,
      newRowRnc.trim() || 'Pendiente verificar',
      newRowTel.trim() || 'Pendiente verificar',
      newRowEstado,
      newRowUbicacion.trim() || 'República Dominicana',
      'No especificado',
      'No especificada',
      linkedinQuery,
      newRowUrl.trim() || 'N/A',
      'Registro Manual Web',
      new Date().toISOString().slice(0, 19).replace('T', ' '),
      '',
    ];

    setPendingMutation({
      title: 'Confirmar inserción de fila en Google Sheets',
      description: `Se agregará el proyecto "${newRowProyecto.trim()}" (${priority}) a la pestaña "${activeTabTitle}" del documento "${selectedFile.name}".`,
      confirmLabel: 'Confirmar y guardar fila',
      onConfirm: async () => {
        const token = await getAccessToken();
        if (!token) {
          setNeedsAuth(true);
          return;
        }
        const range = encodeURIComponent(`'${activeTabTitle}'!A:N`);
        const res = await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${selectedFile.id}/values/${range}:append?valueInputOption=USER_ENTERED`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ values: [rowValues] }),
          }
        );
        if (!res.ok) {
          throw new Error(`Error guardando fila en Sheets (HTTP ${res.status})`);
        }
        setNewRowProyecto('');
        setNewRowConstructora('');
        setNewRowUbicacion('');
        setNewRowUrl('');
        setShowAddRowForm(false);
        setSuccessMsg('Fila agregada correctamente a Google Sheets.');
        await loadSheetValues(selectedFile.id, activeTabTitle);
      },
    });
  };

  const handleConfirmMutation = async () => {
    if (!pendingMutation) return;
    setMutating(true);
    setErrorMsg('');
    try {
      await pendingMutation.onConfirm();
      setPendingMutation(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo completar la actualización en Sheets.'
      );
      setPendingMutation(null);
    } finally {
      setMutating(false);
    }
  };

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return spreadsheets;
    return spreadsheets.filter((f) => f.name.toLowerCase().includes(q));
  }, [spreadsheets, searchQuery]);

  if (needsAuth) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-8 max-w-xl mx-auto text-center space-y-5">
        <div className="space-y-2">
          <FileSpreadsheet className="w-8 h-8 text-teal-700 mx-auto" aria-hidden="true" />
          <h2 className="text-lg font-semibold text-slate-900">
            Conectar con Google Sheets y Drive
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Inicia sesión con Google para convertir automáticamente los resultados de <code className="font-mono">leads_rd</code> en un archivo de Google Sheets con encabezados congelados y filtros, o generar el comando CLI con exportación directa al terminar el programa.
          </p>
        </div>

        {errorMsg && (
          <div className="p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        <div className="flex justify-center">
          <button
            type="button"
            className="gsi-material-button"
            onClick={() => void handleLogin()}
            disabled={isLoggingIn}
          >
            <div className="gsi-material-button-state" />
            <div className="gsi-material-button-content-wrapper">
              <div className="gsi-material-button-icon">
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  style={{ display: 'block' }}
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </div>
              <span className="gsi-material-button-contents">
                {isLoggingIn ? 'Conectando...' : 'Sign in with Google'}
              </span>
              <span style={{ display: 'none' }}>Sign in with Google</span>
            </div>
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {/* Barra superior de sesión */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">
            {user?.displayName || user?.email || 'Cuenta Google conectada'}
          </span>
          <span aria-hidden="true">·</span>
          <span>{user?.email}</span>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 underline cursor-pointer ml-1"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            Cerrar sesión
          </button>
        </div>

        <form onSubmit={(e) => void handleCreateLeadsSpreadsheet(e)} className="flex items-center gap-2">
          <input
            type="text"
            value={newSheetTitle}
            onChange={(e) => setNewSheetTitle(e.target.value)}
            placeholder="Nombre de nueva hoja..."
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-700"
          />
          <button
            type="submit"
            disabled={creatingSheet}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            {creatingSheet ? 'Creando...' : 'Nueva hoja vacía'}
          </button>
        </form>
      </div>

      {/* Exportación directa de resultados del programa python hacia Google Sheets */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Exportar Resultados de <code className="font-mono">leads_rd</code> a Google Sheets
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              Al ejecutar <code className="font-mono">leads_rd.py</code> se genera automáticamente{' '}
              <code className="font-mono">Leads_Obras_Activas_RD_YYYY-MM-DD.csv</code> junto al Excel. Carga ese archivo aquí para crear un Google Sheet listo para revisar, o copia el comando CLI para que el programa lo genere directamente al finalizar.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer whitespace-nowrap">
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Cargar CSV de leads_rd
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvFileUpload}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              onClick={() => void handleCopyCliWithToken()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
            >
              {copiedCli ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                  Comando copiado
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copiar comando CLI directo
                </>
              )}
            </button>
          </div>
        </div>

        {leadsDataset ? (
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-700 space-y-0.5">
              <div className="font-semibold text-slate-900">
                Archivo listo: <span className="font-mono">{leadsDataset.filename}</span>
              </div>
              <div className="text-slate-500 font-mono tabular-nums">
                {leadsDataset.rows.length} proyectos · {leadsDataset.headers.length} columnas
              </div>
            </div>

            <button
              type="button"
              onClick={requestExportDatasetToSheets}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
              Generar Google Sheet con todos los resultados
            </button>
          </div>
        ) : (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-500">
            Aún no se detectan archivos CSV en <code className="font-mono">leads_rd/data/output/</code>. Usa «Cargar CSV de leads_rd» tras correr el script o ejecuta <code className="font-mono">leads_rd.py --sheets-token</code>.
          </div>
        )}

        {generatedSheetUrl && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md flex items-center justify-between gap-3 text-xs text-emerald-950">
            <span>Tu archivo en Google Sheets ya está disponible para ver todos los resultados.</span>
            <a
              href={generatedSheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold underline whitespace-nowrap shrink-0"
            >
              Abrir en Google Sheets
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
        )}
      </section>

      {errorMsg && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900">
          {successMsg}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Lista de Hojas de Cálculo en Drive */}
        <div className="bg-white border border-slate-200 rounded-lg flex flex-col max-h-[540px]">
          <div className="p-3.5 border-b border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Hojas en Google Drive</h2>
              <button
                type="button"
                onClick={() => void loadSpreadsheets()}
                disabled={loadingFiles}
                className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                Actualizar
              </button>
            </div>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrar hojas..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {loadingFiles ? (
              <div className="p-4 space-y-2">
                <div className="h-8 bg-slate-100 rounded animate-pulse" />
                <div className="h-8 bg-slate-100 rounded animate-pulse" />
                <div className="h-8 bg-slate-100 rounded animate-pulse" />
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No se encontraron hojas de cálculo.
              </div>
            ) : (
              filteredFiles.map((file) => {
                const active = selectedFile?.id === file.id;
                return (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => void handleSelectSpreadsheet(file)}
                    className={`w-full text-left px-3.5 py-3 transition-colors cursor-pointer space-y-0.5 ${
                      active ? 'bg-teal-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {file.name}
                    </div>
                    {file.modifiedTime && (
                      <div className="text-[11px] font-mono tabular-nums text-slate-400">
                        Modificado: {file.modifiedTime.slice(0, 10)}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Visor y edición controlada de la hoja seleccionada */}
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg flex flex-col max-h-[540px] overflow-hidden">
          {!selectedFile ? (
            <div className="flex-1 p-10 flex flex-col items-center justify-center text-center space-y-2">
              <FileSpreadsheet className="w-7 h-7 text-slate-400" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-700">Selecciona una hoja de cálculo</p>
              <p className="text-xs text-slate-500 max-w-sm">
                Elige un archivo de Google Drive para inspeccionar todos los resultados exportados o añadir un nuevo proyecto.
              </p>
            </div>
          ) : (
            <>
              <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-sm font-semibold text-slate-900 truncate">
                    {selectedFile.name}
                  </span>
                  {selectedFile.webViewLink && (
                    <a
                      href={selectedFile.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-teal-800 hover:underline whitespace-nowrap shrink-0"
                    >
                      Abrir en Sheets
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {sheetTabs.length > 0 && (
                    <select
                      value={activeTabTitle}
                      onChange={(e) => {
                        const nextTab = e.target.value;
                        setActiveTabTitle(nextTab);
                        void loadSheetValues(selectedFile.id, nextTab);
                      }}
                      className="px-2.5 py-1 text-xs bg-white border border-slate-200 rounded-md"
                    >
                      {sheetTabs.map((tab) => (
                        <option key={tab.sheetId} value={tab.title}>
                          {tab.title}
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowAddRowForm((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Agregar fila
                  </button>
                </div>
              </div>

              {showAddRowForm && (
                <form
                  onSubmit={requestAppendRow}
                  className="p-4 border-b border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs"
                >
                  <input
                    required
                    type="text"
                    value={newRowProyecto}
                    onChange={(e) => setNewRowProyecto(e.target.value)}
                    placeholder="Nombre del proyecto *"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  />
                  <input
                    type="text"
                    value={newRowConstructora}
                    onChange={(e) => setNewRowConstructora(e.target.value)}
                    placeholder="Constructora / Promotora"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  />
                  <select
                    value={newRowEstado}
                    onChange={(e) => setNewRowEstado(e.target.value)}
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  >
                    <option value="En construcción">En construcción (ALTA)</option>
                    <option value="En planos">En planos (MEDIA)</option>
                    <option value="Pre-Construcción">Pre-Construcción (MEDIA)</option>
                    <option value="Pre-venta">Pre-venta (MEDIA)</option>
                  </select>
                  <input
                    type="text"
                    value={newRowRnc}
                    onChange={(e) => setNewRowRnc(e.target.value)}
                    placeholder="RNC"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  />
                  <input
                    type="text"
                    value={newRowTel}
                    onChange={(e) => setNewRowTel(e.target.value)}
                    placeholder="Teléfono (809/829/849)"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  />
                  <input
                    type="text"
                    value={newRowUbicacion}
                    onChange={(e) => setNewRowUbicacion(e.target.value)}
                    placeholder="Ubicación (Ciudad, sector)"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded"
                  />
                  <input
                    type="url"
                    value={newRowUrl}
                    onChange={(e) => setNewRowUrl(e.target.value)}
                    placeholder="URL del proyecto"
                    className="px-2.5 py-1.5 bg-white border border-slate-200 rounded sm:col-span-2"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddRowForm(false)}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded cursor-pointer"
                    >
                      Revisar y guardar
                    </button>
                  </div>
                </form>
              )}

              <div className="flex-1 overflow-auto">
                {loadingSheet ? (
                  <div className="p-6 space-y-2">
                    <div className="h-6 bg-slate-100 rounded animate-pulse" />
                    <div className="h-6 bg-slate-100 rounded animate-pulse" />
                    <div className="h-6 bg-slate-100 rounded animate-pulse" />
                  </div>
                ) : rows.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    La pestaña "{activeTabTitle}" está vacía.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                      <tr>
                        {rows[0].map((cell, colIdx) => (
                          <th
                            key={colIdx}
                            className="py-2.5 px-3 font-semibold text-slate-700 whitespace-nowrap"
                          >
                            {cell}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.slice(1).map((row, rowIdx) => (
                        <tr key={rowIdx} className="hover:bg-slate-50">
                          {rows[0].map((_, colIdx) => (
                            <td
                              key={colIdx}
                              className="py-2 px-3 text-slate-700 whitespace-nowrap max-w-[260px] truncate tabular-nums"
                            >
                              {row[colIdx] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Diálogo obligatorio de confirmación antes de crear/modificar datos en Google Sheets */}
      {pendingMutation && (
        <div
          className="fixed inset-0 bg-slate-950/50 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">
              {pendingMutation.title}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {pendingMutation.description}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={mutating}
                onClick={() => setPendingMutation(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void handleConfirmMutation()}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer disabled:opacity-60"
              >
                {mutating ? 'Procesando...' : pendingMutation.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
