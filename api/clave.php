<?php
// Cambio de la propia contraseña.
declare(strict_types=1);
require __DIR__ . '/_init.php';
if (method() !== 'POST') fail('Método no permitido.', 405);
$u = require_login();
frenar('clave', 10, 60);
$in = json_in();
if (!password_verify((string) ($in['actual'] ?? ''), $u['clave_hash'])) {
    audit_server('Cambio de contraseña fallido', ['resultado' => 'denegado', 'detalle' => 'contraseña actual incorrecta']);
    fail('La contraseña actual no es correcta.');
}
$nueva = (string) ($in['nueva'] ?? '');
if ($p = pass_problem($nueva, $u['usuario'])) fail($p);
q('UPDATE usuarios SET clave_hash = ? WHERE id = ?', [password_hash($nueva, PASSWORD_DEFAULT), $u['id']]);
session_regenerate_id(true);
// Cierra las demás sesiones abiertas de este usuario (otras tablets o navegadores).
q("DELETE FROM sesiones WHERE datos LIKE ? AND id <> ?", ['%uid|s:' . strlen($u['id']) . ':"' . $u['id'] . '"%', session_id()]);
audit_server('Cambió su contraseña');
out(['ok' => true, 'csrf' => csrf_token()]);
