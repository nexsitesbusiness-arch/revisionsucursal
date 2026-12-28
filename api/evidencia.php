<?php
// Fotos de evidencia. Se guardan en la base y solo se entregan a quien puede ver el documento.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
$m = method();

function doc_access(array $u, string $docId): array {
    $r = q('SELECT id, sucursal, estado FROM documentos WHERE id = ?', [$docId])->fetch();
    if (!$r || !can_see_doc($u, $r)) fail('Documento no encontrado.', 404);
    return $r;
}

if ($m === 'GET') {
    $ev = q('SELECT id, documento_id, mime, contenido FROM evidencias WHERE id = ?', [(string) ($_GET['id'] ?? '')])->fetch();
    if (!$ev) fail('Foto no encontrada.', 404);
    doc_access($u, $ev['documento_id']);
    header('Content-Type: ' . $ev['mime']);
    header('Content-Disposition: inline; filename="evidencia.jpg"');
    // Sin copia en la caché del navegador (la tablet puede ser compartida); la app ya guarda lo que necesita.
    header('Cache-Control: private, no-store');
    echo $ev['contenido'];
    exit;
}
if ($m !== 'GET') frenar('fotos', 200, 60);
if ($m === 'POST') {
    $docId = (string) ($_GET['doc'] ?? '');
    $d = doc_access($u, $docId);
    // Aprobado: la evidencia queda congelada. Cerrado el conteo: solo la QF y el administrador agregan (revisión).
    if ($d['estado'] === 'aprobado') fail('El documento está aprobado: ya no se pueden agregar fotos.', 403);
    if ($d['estado'] !== 'abierto' && $u['rol'] === 'auxiliar') fail('El conteo ya fue finalizado.', 403);
    $raw = file_get_contents('php://input') ?: '';
    if ($raw === '' || strlen($raw) > MAX_FOTO_BYTES) fail('La foto no es válida o pesa más de 5 MB.');
    // Se valida el tipo real por el contenido, no por el nombre.
    $mime = (new finfo(FILEINFO_MIME_TYPE))->buffer($raw);
    if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) fail('Solo se aceptan fotos JPG, PNG o WebP.');
    // Sin metadatos (EXIF/XMP: ubicación GPS, equipo, fecha, a veces una miniatura): solo queda la imagen.
    $raw = foto_sin_metadatos($raw, $mime);
    if ($raw === null) fail('La foto no es válida.');
    // Cuota por documento.
    $uso = q('SELECT COUNT(*) AS n, COALESCE(SUM(tamano), 0) AS b FROM evidencias WHERE documento_id = ?', [$docId])->fetch();
    if ((int) $uso['n'] >= MAX_FOTOS_DOC || (int) $uso['b'] + strlen($raw) > MAX_BYTES_DOC) fail('Este documento ya tiene el máximo de fotos (' . MAX_FOTOS_DOC . ').', 413);
    $id = rand_id();
    q('INSERT INTO evidencias (id, documento_id, mime, tamano, contenido, creado_por) VALUES (?, ?, ?, ?, ?, ?)', [$id, $docId, $mime, strlen($raw), $raw, $u['id']]);
    audit_server('Servidor: foto de evidencia subida', ['doc_id' => $docId, 'sucursal' => $d['sucursal'], 'detalle' => "foto $id · " . round(strlen($raw) / 1024) . ' KB · sha256 ' . hash('sha256', $raw)]);
    out(['ok' => true, 'id' => $id]);
}
if ($m === 'DELETE') {
    $ev = q('SELECT id, documento_id, creado_por, tamano, contenido, creado_en > NOW() - INTERVAL 1 HOUR AS reciente FROM evidencias WHERE id = ?', [(string) ($_GET['id'] ?? '')])->fetch();
    if (!$ev) out(['ok' => true]);
    $d = doc_access($u, $ev['documento_id']);
    // Con el conteo abierto se puede quitar una foto. Después solo quien la subió, en la primera hora (al cancelar la ventana);
    // aprobado, nunca. Así la evidencia que respalda una diferencia no desaparece.
    if (!puede_borrar_foto($u, (string) $d['estado'], $ev)) {
        audit_server('Intento de borrar foto de evidencia', ['resultado' => 'denegado', 'doc_id' => $ev['documento_id'], 'sucursal' => $d['sucursal'], 'detalle' => 'foto ' . $ev['id']]);
        fail($d['estado'] === 'aprobado' ? 'El documento está aprobado: sus fotos no se pueden borrar.' : 'Esta foto ya no se puede borrar.', 403);
    }
    q('DELETE FROM evidencias WHERE id = ?', [$ev['id']]);
    audit_server('Servidor: foto de evidencia borrada', ['doc_id' => $ev['documento_id'], 'sucursal' => $d['sucursal'], 'detalle' => 'foto ' . $ev['id'] . ' · ' . round(((int) $ev['tamano']) / 1024) . ' KB · sha256 ' . hash('sha256', (string) $ev['contenido'])]);
    out(['ok' => true]);
}
fail('Método no permitido.', 405);
