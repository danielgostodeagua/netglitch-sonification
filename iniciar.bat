@echo off
cd /d "%~dp0"

if not exist "%~dp0.venv\Scripts\pythonw.exe" (
    where uv >nul 2>nul
    if errorlevel 1 (
        echo [ERRO] Ambiente .venv nao encontrado e o comando 'uv' nao esta instalado.
        echo Instala o uv em https://docs.astral.sh/uv/ e volta a abrir este ficheiro.
        pause
        exit /b 1
    )
    echo A preparar ambiente Python pela primeira vez...
    uv sync
    if errorlevel 1 (
        echo [ERRO] Falha ao instalar dependencias com uv sync.
        pause
        exit /b 1
    )
)

start "" "%~dp0.venv\Scripts\pythonw.exe" -m backend.server --tray %*
