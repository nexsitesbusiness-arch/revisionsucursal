<?php
// Solo pruebas: imita el servidor de metadatos de Google y la subida a Cloud Storage (guarda lo subido en GCS_FALSO_DIR).
$u = $_SERVER['REQUEST_URI'];
$dir = getenv('GCS_FALSO_DIR') ?: sys_get_temp_dir();
if (str_contains($u, '/computeMetadata/')) {
    if (($_SERVER['HTTP_METADATA_FLAVOR'] ?? '') !== 'Google') { http_response_code(403); exit; }
    header('Content-Type: application/json'); echo '{"access_token":"tok-prueba","expires_in":3600}'; exit;
}
if (str_contains($u, '/upload/storage/v1/b/')) {
    if (($_SERVER['HTTP_AUTHORIZATION'] ?? '') !== 'Bearer tok-prueba') { http_response_code(401); exit; }
    parse_str(parse_url($u, PHP_URL_QUERY), $q);
    $f = $dir . '/' . str_replace('/', '__', $q['name']);
    if (($q['ifGenerationMatch'] ?? '') === '0' && file_exists($f)) { http_response_code(412); exit; }
    file_put_contents($f, file_get_contents('php://input'));
    header('Content-Type: application/json'); echo '{"name":"' . $q['name'] . '"}'; exit;
}
http_response_code(404);
