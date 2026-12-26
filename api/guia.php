<?php
// Descarga el XML de una guía de despacho electrónica desde el enlace de Acepta (campo "uri" del portal).
// Solo el administrador. Para que el servidor no se use para consultar otros sitios, solo acepta enlaces
// https/http de *.acepta.com con la ruta /v01/… y descarga exclusivamente el XML (ca4webv3/XmlSource).
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
require_role(['admin']);
if (method() !== 'POST') fail('Método no permitido.', 405);

frenar('guia', 30, 60);
$url = trim((string) (json_in()['url'] ?? ''));
$p = parse_url($url);
$host = strtolower((string) ($p['host'] ?? ''));
if (!$p || !in_array($p['scheme'] ?? '', ['http', 'https'], true) || !preg_match('/^[a-z0-9-]+\.acepta\.com$/', $host)
    || !preg_match('#^/v01/[A-Za-z0-9]+$#', (string) ($p['path'] ?? '')) || isset($p['user']) || isset($p['port'])) {
    fail('El enlace no es de una guía de Acepta (debe ser como https://….acepta.com/v01/…).');
}
// El documento se pide siempre por https al mismo servidor de Acepta.
$doc = 'http://' . $host . $p['path'] . (isset($p['query']) ? '?' . $p['query'] : '');
$src = 'https://' . $host . '/ca4webv3/XmlSource?url=' . rawurlencode($doc);

$ch = curl_init($src);
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 20, CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_USERAGENT => 'RevisionSucursal/1.0',
    CURLOPT_NOPROGRESS => false,
    // Corta descargas de más de 5 MB (una guía pesa decenas de KB).
    CURLOPT_PROGRESSFUNCTION => fn($c, $dlTotal, $dl) => $dl > 5 * 1024 * 1024 ? 1 : 0,
]);
$body = curl_exec($ch);
$code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$err = curl_error($ch);
curl_close($ch);
if ($body === false || $code !== 200) {
    audit_server('Error al descargar guía de despacho', ['resultado' => 'error', 'detalle' => $host . ' · ' . ($err ?: 'HTTP ' . $code)]);
    fail('No se pudo descargar la guía desde Acepta. Revisa el enlace o inténtalo de nuevo.', 502);
}
// Acepta responde en ISO-8859-1: se pasa a UTF-8 y se valida que sea una guía (DTE tipo 52).
if (preg_match('/encoding="ISO-8859-1"/i', substr($body, 0, 200))) {
    $body = preg_replace('/encoding="ISO-8859-1"/i', 'encoding="UTF-8"', mb_convert_encoding($body, 'UTF-8', 'ISO-8859-1'), 1);
}
if (!preg_match('#<TipoDTE>\s*52\s*</TipoDTE>#', $body)) fail('El enlace no corresponde a una guía de despacho (DTE tipo 52).', 422);
preg_match('#<Folio>\s*(\d+)\s*</Folio>#', $body, $f);
audit_server('Descargó guía de despacho', ['detalle' => 'folio ' . ($f[1] ?? '?') . ' · ' . $host]);
out(['ok' => true, 'xml' => $body]);
