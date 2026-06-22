#!/bin/bash
source /etc/secrets 2>/dev/null

if [ -z "$GITHUB_PAT" ]; then
  echo "❌ GITHUB_PAT not found"
  exit 1
fi

REPO_URL="https://alikoshh81-web:${GITHUB_PAT}@github.com/alikoshh81-web/THE123.git"

echo "🔗 Adding GitHub remote..."
git remote remove github 2>/dev/null || true
git remote add github "$REPO_URL"

echo "📤 Pushing to GitHub..."
git push github main --force

if [ $? -eq 0 ]; then
  echo "✅ Успешно запушено на https://github.com/alikoshh81-web/THE123"
else
  echo "❌ Ошибка при пуше"
fi

git remote remove github 2>/dev/null
