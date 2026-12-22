@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Apply Unsloth Custom Reasoning Patch

set "PATCH_DIR=%~dp0"
set "TARGET_DIR=%USERPROFILE%\.unsloth\studio\unsloth_studio\Lib\site-packages\studio"

echo ========================================================
echo       Unsloth Studio - Custom Reasoning Patch
echo ========================================================
echo.
echo Перевірка файлів патча...

if not exist "%PATCH_DIR%studio\frontend\dist\" (
    echo [ПОМИЛКА] Не знайдено studio\frontend\dist у папці патча.
    echo Розпакуй увесь ZIP і залиш цей BAT поруч із README-APPLY.txt.
    goto :fail
)
if not exist "%PATCH_DIR%studio\backend\models\providers.py" (
    echo [ПОМИЛКА] Не знайдено providers.py у папці патча.
    goto :fail
)
if not exist "%PATCH_DIR%studio\backend\models\inference.py" (
    echo [ПОМИЛКА] Не знайдено inference.py у папці патча.
    goto :fail
)
if not exist "%PATCH_DIR%studio\backend\core\inference\external_provider.py" (
    echo [ПОМИЛКА] Не знайдено external_provider.py у папці патча.
    goto :fail
)

echo [OK] Файли патча знайдено.
echo.
echo Перевірка стандартного шляху встановлення...

if not exist "%TARGET_DIR%\backend\core\inference\external_provider.py" (
    echo Стандартний шлях не знайдено:
    echo %TARGET_DIR%
    echo.
    echo Вкажи повний шлях до папки "studio" усередині site-packages.
    echo Приклад: C:\Users\ТВОЄ_ІМЯ\.unsloth\studio\unsloth_studio\Lib\site-packages\studio
    echo Встав шлях без лапок.
    set /p "TARGET_DIR=Шлях: "
)

if not exist "%TARGET_DIR%\backend\core\inference\external_provider.py" (
    echo.
    echo [ПОМИЛКА] У вказаній папці не знайдено встановлений Unsloth Studio.
    goto :fail
)
if not exist "%TARGET_DIR%\frontend\dist\" (
    echo.
    echo [ПОМИЛКА] У цільовій папці немає frontend\dist.
    goto :fail
)
if not exist "%TARGET_DIR%\backend\models\providers.py" (
    echo.
    echo [ПОМИЛКА] Не знайдено backend\models\providers.py.
    goto :fail
)
if not exist "%TARGET_DIR%\backend\models\inference.py" (
    echo.
    echo [ПОМИЛКА] Не знайдено backend\models\inference.py.
    goto :fail
)

echo [OK] Встановлений Unsloth Studio знайдено:
echo %TARGET_DIR%
echo.
echo ВАЖЛИВО: повністю закрий Unsloth Studio перед продовженням.
echo Також закрий його фоновий процес, якщо він залишився запущеним.
echo.
choice /C YN /N /M "Продовжити встановлення патча? [Y/N] "
if errorlevel 2 goto :cancel

for /f "delims=" %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "STAMP=%%i"
if not defined STAMP set "STAMP=backup"

set "BACKUP_DIR=%TEMP%\unsloth-studio-backup-%STAMP%"
echo.
echo 1. Створення резервної копії:
echo %BACKUP_DIR%

mkdir "%BACKUP_DIR%\frontend" 2>nul
mkdir "%BACKUP_DIR%\backend\models" 2>nul
mkdir "%BACKUP_DIR%\backend\core\inference" 2>nul

xcopy "%TARGET_DIR%\frontend\dist" "%BACKUP_DIR%\frontend\dist\" /E /I /H /K /Y >nul
if errorlevel 2 (
    echo [ПОМИЛКА] Не вдалося створити резервну копію frontend.
    goto :fail
)
copy /y "%TARGET_DIR%\backend\models\providers.py" "%BACKUP_DIR%\backend\models\" >nul
if errorlevel 1 goto :backup_failed
copy /y "%TARGET_DIR%\backend\models\inference.py" "%BACKUP_DIR%\backend\models\" >nul
if errorlevel 1 goto :backup_failed
copy /y "%TARGET_DIR%\backend\core\inference\external_provider.py" "%BACKUP_DIR%\backend\core\inference\" >nul
if errorlevel 1 goto :backup_failed
echo [OK] Резервну копію створено.

echo.
echo 2. Оновлення файлів бекенду...
copy /y "%PATCH_DIR%studio\backend\models\providers.py" "%TARGET_DIR%\backend\models\providers.py" >nul
if errorlevel 1 goto :install_failed
copy /y "%PATCH_DIR%studio\backend\models\inference.py" "%TARGET_DIR%\backend\models\inference.py" >nul
if errorlevel 1 goto :install_failed
copy /y "%PATCH_DIR%studio\backend\core\inference\external_provider.py" "%TARGET_DIR%\backend\core\inference\external_provider.py" >nul
if errorlevel 1 goto :install_failed
echo [OK] Файли бекенду оновлено.

echo.
echo 3. Оновлення frontend dist...
robocopy "%PATCH_DIR%studio\frontend\dist" "%TARGET_DIR%\frontend\dist" /MIR
if errorlevel 8 goto :install_failed
echo [OK] Frontend оновлено.

echo.
echo ========================================================
echo [УСПІХ] Патч встановлено.
echo Резервна копія:
echo %BACKUP_DIR%
echo.
echo Тепер запусти Unsloth Studio та перевір Custom connection.
echo Не видаляй резервну копію, доки не переконаєшся, що все працює.
echo ========================================================
pause
exit /b 0

:backup_failed
echo.
echo [ПОМИЛКА] Не вдалося повністю створити резервну копію.
echo Оновлення скасовано. Перевір доступ до папки.
goto :fail

:install_failed
echo.
echo [ПОМИЛКА] Під час встановлення сталася помилка.
echo Резервна копія, якщо була створена:
echo %BACKUP_DIR%
echo Поверни з неї попередні файли вручну перед наступним запуском.
goto :fail

:cancel
echo.
echo Встановлення скасовано. Жодних змін не внесено.
pause
exit /b 0

:fail
echo.
pause
exit /b 1
