@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ============================================================
echo   Leads Obras Activas RD - Ejecucion Automatica (Windows)
echo ============================================================

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python 3.11+ no encontrado en el PATH. Instale Python desde python.org
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/4] Creando entorno virtual .venv...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] No se pudo crear el entorno virtual.
        pause
        exit /b 1
    )
)

call ".venv\Scripts\activate.bat"

echo [2/4] Verificando e instalando dependencias...
python -m pip install --upgrade pip --quiet
pip install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] Fallo la instalacion de dependencias.
    pause
    exit /b 1
)

if not exist ".venv\.playwright_chromium_ok" (
    echo [3/4] Instalando navegador Chromium para Playwright...
    playwright install chromium
    if errorlevel 1 (
        echo [ERROR] Fallo la instalacion de Chromium.
        pause
        exit /b 1
    )
    type nul > ".venv\.playwright_chromium_ok"
) else (
    echo [3/4] Chromium ya verificado en .venv.
)

echo [4/4] Ejecutando pipeline completo y abriendo Excel resultante...
python leads_rd.py --open-excel %*
set EXIT_CODE=%ERRORLEVEL%

if not "%EXIT_CODE%"=="0" (
    echo [ERROR] El pipeline finalizo con codigo %EXIT_CODE%. Revise data\logs\
    pause
    exit /b %EXIT_CODE%
)

echo Proceso completado exitosamente.
endlocal
