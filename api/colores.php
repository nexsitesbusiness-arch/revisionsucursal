<?php
// Colores de la "caja dividida" para recibir pedidos: a cada producto se le asigna un color (0 a 5) y se recuerda
// para los próximos pedidos. No es un dato sensible; lo leen y lo completan todos los usuarios con sesión.
// Regla: el primer color asignado a un producto se mantiene (dos tablets a la vez no lo cambian).
declare(strict_types=1);
require __DIR__ . '/_init.php';
$u = require_login();
const N_COLORES = 6;
function colores_leer(bool $bloquear = false): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "colores"' . ($bloquear ? ' FOR UPDATE' : ''))->fetch();
    $m = $r ? (json_decode($r['valor'], true) ?: []) : [];
    return is_array($m) ? $m : [];
}
if (method() === 'GET') out(['ok' => true, 'colores' => (object) colores_leer()]);
// Claves de los productos del maestro (m:material, c:código de barras), normalizadas igual que colorKey() de la app.
function claves_maestro(): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "catalogo"')->fetch();
    $c = $r ? (json_decode($r['valor'], true) ?: []) : [];
    $norm = function ($v): string {
        $s = strtoupper(preg_replace('/\s+/', '', (string) $v));
        if (preg_match('/^\d+$/', $s)) $s = ltrim($s, '0');
        return preg_replace('/[^\p{L}\p{N} :._\-\/]/u', '_', $s);
    };
    $k = [];
    foreach ($c['items'] ?? [] as $p) {
        if (!empty($p['sku'])) $k['m:' . $norm($p['sku'])] = true;
        if (!empty($p['ean'])) $k['c:' . $norm($p['ean'])] = true;
    }
    return $k;
}
const MAX_FUERA_MAESTRO = 5000; // productos fuera del maestro (códigos desconocidos, nombres) que pueden guardar color
if (method() === 'POST') {
    frenar('colores', 120, 60);
    $nuevos = json_in()['nuevos'] ?? null;
    if (!is_array($nuevos) || ($nuevos && array_is_list($nuevos)) || count($nuevos) > 2000) fail('Lista de colores no válida.');
    $maestro = claves_maestro();
    // La fila existe antes de bloquearla: así dos tablets que guardan a la vez esperan su turno (sin bloqueo de rango).
    q('INSERT IGNORE INTO configuracion (clave, valor) VALUES ("colores", "{}")');
    $pdo = db();
    $pdo->beginTransaction();
    $m = colores_leer(true);
    $fuera = 0;
    foreach ($m as $k => $v) if (!isset($maestro[$k])) $fuera++;
    $agregados = 0;
    foreach ($nuevos as $k => $v) {
        $k = (string) $k;
        if (!preg_match('/^[mcn]:[\p{L}\p{N} :._\-\/]{1,78}$/u', $k) || !is_int($v) || $v < 0 || $v >= N_COLORES) continue;
        if (array_key_exists($k, $m)) continue; // el primero que asigna gana
        // Los del maestro siempre; los demás, hasta un tope (así nadie puede llenar la lista y bloquear los colores).
        if (!isset($maestro[$k])) { if ($fuera >= MAX_FUERA_MAESTRO) continue; $fuera++; }
        $m[$k] = $v; $agregados++;
    }
    if ($agregados) q('UPDATE configuracion SET valor = ?, actualizado_por = ? WHERE clave = "colores"', [json_guardar($m), $u['id']]);
    $pdo->commit();
    out(['ok' => true, 'colores' => (object) $m, 'agregados' => $agregados]);
}
fail('Método no permitido.', 405);
