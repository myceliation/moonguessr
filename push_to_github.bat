@echo off
cd /d "%~dp0"
if not exist .git (
  git init -b main
  git remote add origin https://github.com/myceliation/moon-guesser.git
)
git add -A
git commit -m "Update Moon guesser"
git push -u origin main
pause
