import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useApiIsLoaded,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { ExternalLink, Layers, MapPin, Search } from 'lucide-react';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';

interface PlaceMarkerRecord {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  googleMapsURI?: string;
}

const DR_DEFAULT_CENTER = { lat: 18.4861, lng: -69.9312 };

const QUICK_SEARCH_QUERIES = [
  'Constructora Santo Domingo',
  'Obras civiles Santiago de los Caballeros',
  'Desarrolladora inmobiliaria Punta Cana',
];

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('Quota') ||
    msg.includes('429')
  );
}

interface MarkerItemProps {
  item: PlaceMarkerRecord;
  isSelected: boolean;
  onSelect: (item: PlaceMarkerRecord) => void;
  onClose: () => void;
}

function PlaceAdvancedMarker({ item, isSelected, onSelect, onClose }: MarkerItemProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: item.lat, lng: item.lng }}
        title={item.name}
        onClick={() => onSelect(item)}
      >
        <Pin
          background={isSelected ? '#0F766E' : '#0F172A'}
          borderColor={isSelected ? '#115E59' : '#334155'}
          glyphColor="#FFFFFF"
          scale={isSelected ? 1.2 : 1.0}
        />
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} maxWidth={280} onCloseClick={onClose}>
          <div className="space-y-1.5 text-slate-900 p-0.5">
            <div className="text-xs font-semibold leading-snug">{item.name}</div>
            {item.address && (
              <div className="text-[11px] text-slate-600 leading-relaxed">{item.address}</div>
            )}
            <div className="text-[11px] font-mono tabular-nums text-slate-500">
              {item.lat.toFixed(5)}, {item.lng.toFixed(5)}
            </div>
            {item.googleMapsURI && (
              <a
                href={item.googleMapsURI}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-800 hover:underline pt-0.5"
              >
                Abrir en Google Maps
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
}

function MapWorkspaceInner() {
  const map = useMap();
  const placesLib = useMapsLibrary('places');
  const isLoaded = useApiIsLoaded();
  const loadingStatus = useApiLoadingStatus();

  const [queryInput, setQueryInput] = useState('');
  const [mapTypeId, setMapTypeId] = useState<'roadmap' | 'hybrid' | 'terrain'>('roadmap');
  const [markers, setMarkers] = useState<PlaceMarkerRecord[]>([]);
  const [selectedMarker, setSelectedMarker] = useState<PlaceMarkerRecord | null>(null);
  const [searchingText, setSearchingText] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const autocompleteOptions = useMemo<Partial<google.maps.places.AutocompleteRequest>>(
    () => ({
      includedRegionCodes: ['do'],
      language: 'es',
      region: 'do',
    }),
    []
  );

  const { suggestions, isLoading: acLoading, error: acError, retry, resetSession } =
    useAutocompleteSuggestions(queryInput, autocompleteOptions);

  useEffect(() => {
    if (loadingStatus === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  }, [loadingStatus]);

  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapTypeId);
  }, [map, mapTypeId]);

  const focusPlaceRecord = useCallback(
    (record: PlaceMarkerRecord, zoom = 14) => {
      setSelectedMarker(record);
      if (map) {
        map.panTo({ lat: record.lat, lng: record.lng });
        map.setZoom(zoom);
      }
    },
    [map]
  );

  const handleSelectSuggestion = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      if (!placesLib || !suggestion.placePrediction) return;

      const place = suggestion.placePrediction.toPlace();
      try {
        await place.fetchFields({
          fields: ['id', 'displayName', 'formattedAddress', 'location', 'viewport', 'googleMapsURI'],
        });

        const loc = place.location;
        if (!loc) return;

        const record: PlaceMarkerRecord = {
          id: place.id || `${loc.lat()}-${loc.lng()}`,
          name: place.displayName || suggestion.placePrediction.text.text,
          address: place.formattedAddress || '',
          lat: loc.lat(),
          lng: loc.lng(),
          googleMapsURI: place.googleMapsURI || undefined,
        };

        setMarkers((prev) => {
          const filtered = prev.filter((p) => p.id !== record.id);
          return [record, ...filtered];
        });
        setQueryInput('');
        resetSession();

        if (map && place.viewport) {
          map.fitBounds(place.viewport);
          setSelectedMarker(record);
        } else {
          focusPlaceRecord(record, 14);
        }
      } catch (err: unknown) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSearchError('No se pudo obtener la ubicación del lugar seleccionado.');
      }
    },
    [placesLib, map, resetSession, focusPlaceRecord]
  );

  const executeTextSearch = useCallback(
    async (textQuery: string) => {
      const trimmed = textQuery.trim();
      if (!placesLib || !trimmed) return;

      const reqId = ++requestIdRef.current;
      setSearchingText(true);
      setSearchError(null);

      try {
        const { places } = await placesLib.Place.searchByText({
          textQuery: trimmed,
          region: 'do',
          language: 'es',
          maxResultCount: 8,
          fields: ['id', 'displayName', 'formattedAddress', 'location', 'googleMapsURI'],
        });

        if (reqId !== requestIdRef.current) return;

        const mapped: PlaceMarkerRecord[] = (places ?? [])
          .filter((p) => p.location)
          .map((p) => ({
            id: p.id || `${p.location!.lat()}-${p.location!.lng()}`,
            name: p.displayName || 'Ubicación en RD',
            address: p.formattedAddress || '',
            lat: p.location!.lat(),
            lng: p.location!.lng(),
            googleMapsURI: p.googleMapsURI || undefined,
          }));

        setMarkers(mapped);
        resetSession();

        if (mapped.length > 0 && map) {
          const bounds = new google.maps.LatLngBounds();
          mapped.forEach((m) => bounds.extend({ lat: m.lat, lng: m.lng }));
          map.fitBounds(bounds);
          setSelectedMarker(mapped[0]);
        } else {
          setSelectedMarker(null);
          setSearchError('No se encontraron resultados para esa consulta en República Dominicana.');
        }
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSearchError('Error consultando Places API (New). Verifica la conexión o cuota.');
      } finally {
        if (reqId === requestIdRef.current) {
          setSearchingText(false);
        }
      }
    },
    [placesLib, map, resetSession]
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeTextSearch(queryInput);
  };

  return (
    <div className="space-y-4">
      {/* Barra de búsqueda y controles de capa geotécnica */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <form onSubmit={handleSubmit} className="relative flex-1 flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Buscar sector, proyecto, avenida o constructora en RD (ej. Piantini, Punta Cana, Santiago)..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-700 focus:bg-white"
              />

              {suggestions.length > 0 && (
                <ul className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-md shadow-lg z-30 max-h-60 overflow-y-auto divide-y divide-slate-100">
                  {suggestions.map((suggestion) => {
                    const pred = suggestion.placePrediction;
                    if (!pred) return null;
                    return (
                      <li key={pred.placeId || pred.text.text}>
                        <button
                          type="button"
                          onClick={() => void handleSelectSuggestion(suggestion)}
                          className="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-teal-50 hover:text-teal-900 flex items-center gap-2 cursor-pointer"
                        >
                          <MapPin className="w-3.5 h-3.5 text-teal-700 shrink-0" aria-hidden="true" />
                          <span className="truncate">{pred.text.text}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <button
              type="submit"
              disabled={!isLoaded || searchingText || !queryInput.trim()}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {searchingText ? 'Buscando...' : 'Buscar en RD'}
            </button>
          </form>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md shrink-0">
            <Layers className="w-3.5 h-3.5 text-slate-500 ml-1.5 mr-1" aria-hidden="true" />
            {(
              [
                { id: 'roadmap', label: 'Mapa' },
                { id: 'terrain', label: 'Relieve' },
                { id: 'hybrid', label: 'Satélite' },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setMapTypeId(mode.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  mapTypeId === mode.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Consultas rápidas:</span>
          {QUICK_SEARCH_QUERIES.map((q) => (
            <button
              key={q}
              type="button"
              disabled={!isLoaded || searchingText}
              onClick={() => {
                setQueryInput(q);
                void executeTextSearch(q);
              }}
              className="px-2.5 py-1 text-xs text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        {(acError || searchError) && (
          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 flex items-center justify-between gap-2">
            <span>{searchError || 'No se pudieron obtener sugerencias de autocompletado.'}</span>
            {acError && (
              <button
                type="button"
                onClick={retry}
                className="underline font-semibold whitespace-nowrap cursor-pointer"
              >
                Reintentar
              </button>
            )}
          </div>
        )}
      </div>

      {/* Contenedor principal: Mapa + Lista lateral de lugares verificados */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-stretch">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="w-full h-[520px] relative">
            {loadingStatus === APILoadingStatus.FAILED ||
            loadingStatus === APILoadingStatus.AUTH_FAILURE ? (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-50">
                <p className="text-sm font-semibold text-slate-900">
                  No se pudo inicializar Google Maps
                </p>
                <p className="text-xs text-slate-600 mt-1 max-w-md">
                  Verifica que la clave <code className="font-mono">VITE_GOOGLE_MAPS_API_KEY</code> esté activa y autorizada para Maps JavaScript API y Places API (New).
                </p>
              </div>
            ) : (
              <GoogleMap
                mapId="DEMO_MAP_ID"
                defaultCenter={DR_DEFAULT_CENTER}
                defaultZoom={8}
                gestureHandling="greedy"
                internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                style={{ width: '100%', height: '100%' }}
              >
                {markers.map((item) => (
                  <PlaceAdvancedMarker
                    key={item.id}
                    item={item}
                    isSelected={selectedMarker?.id === item.id}
                    onSelect={(rec) => focusPlaceRecord(rec, 14)}
                    onClose={() => setSelectedMarker(null)}
                  />
                ))}
              </GoogleMap>
            )}

            {acLoading && (
              <div className="absolute bottom-3 left-3 bg-white/95 border border-slate-200 px-2.5 py-1 rounded text-[11px] text-slate-600 shadow-sm">
                Consultando sugerencias en República Dominicana...
              </div>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg flex flex-col max-h-[520px]">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Ubicaciones encontradas</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {markers.length} resultados
            </span>
          </div>

          {markers.length === 0 ? (
            <div className="flex-1 p-6 flex flex-col items-center justify-center text-center space-y-2">
              <MapPin className="w-6 h-6 text-slate-400" aria-hidden="true" />
              <p className="text-xs font-medium text-slate-700">
                Sin ubicaciones cargadas todavía
              </p>
              <p className="text-xs text-slate-500 leading-relaxed max-w-xs">
                Usa el buscador superior o selecciona una consulta rápida para ubicar zonas, constructoras y frentes de obra en República Dominicana.
              </p>
            </div>
          ) : (
            <ul className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {markers.map((item) => {
                const active = selectedMarker?.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => focusPlaceRecord(item, 15)}
                      className={`w-full text-left px-4 py-3 transition-colors cursor-pointer space-y-1 ${
                        active ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {item.name}
                      </div>
                      {item.address && (
                        <div className="text-[11px] text-slate-600 line-clamp-2">
                          {item.address}
                        </div>
                      )}
                      <div className="text-[11px] font-mono tabular-nums text-slate-400">
                        {item.lat.toFixed(5)}, {item.lng.toFixed(5)}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function DominicanMapExplorer() {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

  if (!apiKey) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-center space-y-2">
        <p className="text-sm font-semibold text-slate-900">
          Clave de Google Maps no configurada
        </p>
        <p className="text-xs text-slate-600">
          Configura <code className="font-mono">VITE_GOOGLE_MAPS_API_KEY</code> en los secretos del entorno para habilitar el mapa interactivo de República Dominicana.
        </p>
      </div>
    );
  }

  return (
    <APIProvider apiKey={apiKey} language="es" region="DO" libraries={['places', 'marker']}>
      <MapWorkspaceInner />
    </APIProvider>
  );
}
