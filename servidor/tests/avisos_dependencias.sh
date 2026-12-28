#!/usr/bin/env bash
# Consulta en OSV (api.osv.dev) si hay avisos de seguridad para las librerías de npm de vendor/sbom.cdx.json.
# Las excepciones revisadas están en el mismo archivo ("x-excepciones"). Sale con 1 si hay un aviso nuevo.
# Lo corre .github/workflows/avisos.yml una vez al mes y en cada cambio (aparte de la publicación: no la detiene).
set -uo pipefail
cd "$(dirname "$0")/../.."
SBOM=vendor/sbom.cdx.json
consulta=$(jq -c '{queries: [.components[] | select(.purl | startswith("pkg:npm/")) | {package: {purl: .purl}}]}' "$SBOM")
purls=$(jq -r '[.components[] | select(.purl | startswith("pkg:npm/")) | .purl] | .[]' "$SBOM")
r=$(curl -sf -m 60 -X POST https://api.osv.dev/v1/querybatch -d "$consulta") || { echo "No se pudo consultar OSV (sin conexión)."; exit 2; }
nuevos=0; i=0
while read -r purl; do
  for id in $(jq -r ".results[$i].vulns[]?.id" <<< "$r"); do
    if jq -e --arg id "$id" --arg p "$purl" '."x-excepciones"[] | select(.id == $id and .purl == $p)' "$SBOM" >/dev/null; then
      echo "  (excepción revisada) $purl $id"
    else
      echo "  AVISO NUEVO: $purl $id  https://osv.dev/vulnerability/$id"; nuevos=$((nuevos + 1))
    fi
  done
  i=$((i + 1))
done <<< "$purls"
echo "Librerías revisadas: $(wc -l <<< "$purls") · avisos nuevos: $nuevos"
[ "$nuevos" -eq 0 ]
