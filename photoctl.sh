#!/bin/bash

# Script de envoltura para photoctl
# Obtiene la ruta del directorio donde se encuentra este script
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

# Ejecuta el comando de node pasando todos los argumentos
node "$SCRIPT_DIR/src/cli/index.js" "$@"
