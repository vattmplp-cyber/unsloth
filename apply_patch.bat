@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Unsloth Custom Reasoning Patch

set "PATCH_DIR=%~dp0"
set "TARGET_DIR=%USERPROFILE%\.unsloth\studio\unsloth_studio\Lib\site-packages\studio"
set "BACKUP_DIR=%TEMP%\Unsloth_Reasoning_Backup_%RANDOM%_%RANDOM%"

echo ========================================================
echo Unsloth Studio Custom Reasoning Patch
echo ========================================================
echo.
echo Checking patch files...

if not exist "%PATCH_DIR%studio\frontend\dist\" goto missing_patch_dist
if not exist "%PATCH_DIR%studio\backend\models\providers.py" goto missing_patch_providers
if not exist "%PATCH_DIR%studio\backend\models\inference.py" goto missing_patch_inference
if not exist "%PATCH_DIR%studio\backend\core\inference\external_provider.py" goto missing_patch_external

echo Patch files found.
echo.
echo Checking the default Unsloth installation path...

if exist "%TARGET_DIR%\backend\core\inference\external_provider.py" goto target_found

echo Default installation path was not found.
echo Enter the full path to the installed site-packages\studio folder.
echo Example: C:\Users\YourName\.unsloth\studio\unsloth_studio\Lib\site-packages\studio
echo Do not include quotation marks.
set "TARGET_DIR="
set /p "TARGET_DIR=Studio folder path: "
set "TARGET_DIR=%TARGET_DIR:"=%"

if not exist "%TARGET_DIR%\backend\core\inference\external_provider.py" goto target_not_found

goto target_validate

:target_found
echo Default installation path found.

:target_validate
if not exist "%TARGET_DIR%\frontend\dist\" goto target_dist_missing
if not exist "%TARGET_DIR%\backend\models\providers.py" goto target_providers_missing
if not exist "%TARGET_DIR%\backend\models\inference.py" goto target_inference_missing

echo.
echo Target folder validated.
echo.
echo Close Unsloth Studio completely before continuing.
echo Press Y to continue or N to cancel.
choice /C YN /N
if errorlevel 2 goto cancelled

echo.
echo Creating a backup...
mkdir "%BACKUP_DIR%\frontend" 2>nul
mkdir "%BACKUP_DIR%\backend\models" 2>nul
mkdir "%BACKUP_DIR%\backend\core\inference" 2>nul

robocopy "%TARGET_DIR%\frontend\dist" "%BACKUP_DIR%\frontend\dist" /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS
if errorlevel 8 goto backup_failed
copy /Y "%TARGET_DIR%\backend\models\providers.py" "%BACKUP_DIR%\backend\models\providers.py" >nul
if errorlevel 1 goto backup_failed
copy /Y "%TARGET_DIR%\backend\models\inference.py" "%BACKUP_DIR%\backend\models\inference.py" >nul
if errorlevel 1 goto backup_failed
copy /Y "%TARGET_DIR%\backend\core\inference\external_provider.py" "%BACKUP_DIR%\backend\core\inference\external_provider.py" >nul
if errorlevel 1 goto backup_failed

echo Backup created successfully.
echo.
echo Updating backend files...
copy /Y "%PATCH_DIR%studio\backend\models\providers.py" "%TARGET_DIR%\backend\models\providers.py" >nul
if errorlevel 1 goto install_failed
copy /Y "%PATCH_DIR%studio\backend\models\inference.py" "%TARGET_DIR%\backend\models\inference.py" >nul
if errorlevel 1 goto install_failed
copy /Y "%PATCH_DIR%studio\backend\core\inference\external_provider.py" "%TARGET_DIR%\backend\core\inference\external_provider.py" >nul
if errorlevel 1 goto install_failed

echo Updating frontend files...
robocopy "%PATCH_DIR%studio\frontend\dist" "%TARGET_DIR%\frontend\dist" /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS
if errorlevel 8 goto install_failed

echo.
echo ========================================================
echo SUCCESS. Patch installed.
echo Backup folder:
echo "%BACKUP_DIR%"
echo Start Unsloth Studio and check the Custom connection settings.
echo Keep the backup until everything has been tested.
echo ========================================================
pause
exit /b 0

:missing_patch_dist
echo ERROR: Missing studio\frontend\dist in the extracted patch folder.
goto failed

:missing_patch_providers
echo ERROR: Missing providers.py in the patch folder.
goto failed

:missing_patch_inference
echo ERROR: Missing inference.py in the patch folder.
goto failed

:missing_patch_external
echo ERROR: Missing external_provider.py in the patch folder.
goto failed

:target_not_found
echo ERROR: The selected folder is not a valid Unsloth Studio installation.
goto failed

:target_dist_missing
echo ERROR: The installation folder has no frontend\dist directory.
goto failed

:target_providers_missing
echo ERROR: The installation folder has no backend\models\providers.py file.
goto failed

:target_inference_missing
echo ERROR: The installation folder has no backend\models\inference.py file.
goto failed

:backup_failed
echo ERROR: Backup could not be completed. No patch files were changed.
goto failed

:install_failed
echo ERROR: Patch installation failed. Restoring files from the backup...
robocopy "%BACKUP_DIR%\frontend\dist" "%TARGET_DIR%\frontend\dist" /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS
copy /Y "%BACKUP_DIR%\backend\models\providers.py" "%TARGET_DIR%\backend\models\providers.py" >nul
copy /Y "%BACKUP_DIR%\backend\models\inference.py" "%TARGET_DIR%\backend\models\inference.py" >nul
copy /Y "%BACKUP_DIR%\backend\core\inference\external_provider.py" "%TARGET_DIR%\backend\core\inference\external_provider.py" >nul
echo Previous files were restored where possible.
goto failed

:cancelled
echo Installation cancelled. No files were changed.
pause
exit /b 0

:failed
echo.
pause
exit /b 1
