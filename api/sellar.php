<?php
// Publica el sello diario de la bitácora en Cloud Storage. Lo llama Cloud Scheduler (ver DEPLOY.md), sin sesión:
// se autentica con el encabezado X-Sello-Token, que debe coincidir con la variable SELLO_TOKEN (Secret Manager).
// Sin SELLO_TOKEN o sin SELLO_BUCKET configurados, no existe (404).
declare(strict_types=1);
$lib = is_file(__DIR__ . '/../servidor/lib.php') ? __DIR__ . '/../servidor/lib.php' : __DIR__ . '/../../servidor/lib.php';
require $lib;
security_headers();
$token = (string) getenv('SELLO_TOKEN');
$bucket = (string) getenv('SELLO_BUCKET');
if (strlen($token) < 32 || $bucket === '') fail('No encontrado.', 404);
if (method() !== 'POST') fail('Método no permitido.', 405);
$dado = $_SERVER['HTTP_X_SELLO_TOKEN'] ?? '';
if (!is_string($dado) || !hash_equals($token, $dado)) {
    frenar('sellar', 10, 60);
    audit_server('Intento de publicar el sello sin permiso', ['resultado' => 'denegado']);
    fail('No autorizado.', 403);
}
$s = sello_actual();
$nombre = 'sellos/' . (new DateTime('now', new DateTimeZone('America/Santiago')))->format('Y-m-d_His') . '_n' . $s['n'] . '.json';
$r = subir_gcs($bucket, $nombre, json_encode($s, JSON_UNESCAPED_UNICODE));
audit_server($r['ok'] ? 'Servidor: sello de la bitácora publicado' : 'Servidor: error al publicar el sello', ['resultado' => $r['ok'] ? 'ok' : 'error',
    'detalle' => "gs://$bucket/$nombre · registro {$s['n']} · {$s['hash']}" . ($r['ok'] ? '' : ' · ' . $r['error'])]);
if (!$r['ok']) fail('No se pudo publicar el sello: ' . $r['error'], 502);
out(['ok' => true, 'objeto' => "gs://$bucket/$nombre", 'sello' => $s]);
