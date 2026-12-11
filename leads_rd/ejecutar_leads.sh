#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "============================================================"
echo "  Leads Obras Activas RD - Ejecucion Automatica (Linux/macOS)"
echo "============================================================"

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] python3 no encontrado. Instale Python >= 3.11."
  exit 1
fi

if [ ! -d ".venv" ]; then
  echo "[1/4] Creando entorno virtual .venv..."
  python3 -m venv .venv
fi

# shellcheck disable=SC1091
source ".venv/bin/activate"

echo "[2/4] Verificando e instalando dependencias..."
python -m pip install --upgrade pip --quiet
pip install -r requirements.txt

if [ ! -f ".venv/.playwright_chromium_ok" ]; then
  echo "[3/4] Instalando navegador Chromium para Playwright..."
  playwright install chromium
  touch ".venv/.playwright_chromium_ok"
else
  echo "[3/4] Chromium ya verificado en .venv."
fi

echo "[4/4] Ejecutando pipeline completo y abriendo Excel resultante..."
python leads_rd.py --open-excel "$@"

echo "Proceso completado exitosamente."
