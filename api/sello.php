<?php
// Sello de la bitácora (solo administrador).
// GET: el sello actual (último número y su hash) para guardarlo fuera del sistema.
// POST {sellos: [...]}: compara sellos guardados afuera con la bitácora actual.
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_role(['admin']);
if (method() === 'GET') {
    $s = sello_actual();
    audit_server('Descargó el sello de la bitácora', ['detalle' => "registro {$s['n']} · {$s['hash']}"]);
    out(['ok' => true, 'sello' => $s]);
}
if (method() === 'POST') {
    frenar('sellos', 20, 60);
    $in = json_in();
    $lista = is_array($in['sellos'] ?? null) ? array_slice(array_values($in['sellos']), 0, 5000) : [];
    if (!$lista) fail('No llegó ningún sello.');
    $ini = bitacora_inicio();
    $ultimo = (int) (q('SELECT MAX(n) FROM bitacora')->fetchColumn() ?: 0);
    if ($ultimo === 0) $ultimo = $ini['n'] - 1;
    $res = array_map(fn($s) => verificar_sello($s, $ini, $ultimo), $lista);
    $malos = count(array_filter($res, fn($r) => $r['ok'] === false));
    $buenos = count(array_filter($res, fn($r) => $r['ok'] === true));
    audit_server('Verificó la bitácora con sellos externos', ['resultado' => $malos ? 'error' : 'ok',
        'detalle' => "$buenos coinciden · $malos no coinciden · " . (count($res) - $buenos - $malos) . ' en tramos archivados']);
    out(['ok' => true, 'ultimo' => $ultimo, 'resultados' => $res, 'coinciden' => $buenos, 'noCoinciden' => $malos]);
}
fail('Método no permitido.', 405);
