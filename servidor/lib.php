<?php
// Biblioteca común de la API: conexión, sesión segura, permisos, CSRF y bitácora.
// La configuración se lee de variables de entorno (nunca credenciales en el código):
//   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS  (o DB_SOCKET para Cloud SQL)
declare(strict_types=1);

date_default_timezone_set('America/Santiago');
ini_set('display_errors', '0');
error_reporting(E_ALL);

const IDLE_SECONDS = 1800;          // cierre de sesión tras 30 min sin uso
const MAX_INTENTOS = 5;             // intentos fallidos antes de bloquear
const BLOQUEO_MS = 5 * 60 * 1000;   // bloqueo de 5 minutos
const VENTANA_MS = 15 * 60 * 1000;  // los intentos fallidos se cuentan dentro de 15 minutos
const MAX_INTENTOS_IP = 20;         // fallidos desde una misma IP (en cualquier cuenta) antes de bloquear esa IP
const BLOQUEO_IP_MS = 15 * 60 * 1000;
const MAX_INTENTOS_CUENTA = 30;     // fallidos en una cuenta desde cualquier lugar (tope si la IP no es confiable)
const BLOQUEO_CUENTA_MS = 15 * 60 * 1000;
const MAX_FOTO_BYTES = 5 * 1024 * 1024;
const MAX_FOTOS_DOC = 150;           // fotos por documento
const MAX_BYTES_DOC = 250 * 1024 * 1024; // y peso total por documento

// ---------- Respuestas ----------
function security_headers(): void {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: same-origin');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    if (is_https()) header('Strict-Transport-Security: max-age=31536000; includeSubDomains');
}
function is_https(): bool {
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}
function out($data, int $code = 200): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
function fail(string $msg, int $code = 400, array $extra = []): never {
    out(['ok' => false, 'error' => $msg] + $extra, $code);
}
// Tope de tamaño: 2 MB para todo, salvo documentos (16 MB, un inventario grande) y el maestro (30 MB).
function json_in(int $max = 2 * 1024 * 1024): array {
    $largo = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($largo > $max) fail('La solicitud es demasiado grande.', 413);
    $raw = file_get_contents('php://input', false, null, 0, $max + 1) ?: '';
    if (strlen($raw) > $max) fail('La solicitud es demasiado grande.', 413);
    $d = json_decode($raw, true);
    if (!is_array($d)) return [];
    // Un número fuera de rango (p. ej. 1e400) llega como infinito y después no se puede guardar: se rechaza aquí.
    $malo = false;
    array_walk_recursive($d, function ($v) use (&$malo) { if (is_float($v) && !is_finite($v)) $malo = true; });
    if ($malo) fail('Hay un número fuera de rango.', 400);
    return $d;
}
// JSON para guardar: si algo no se puede convertir, se detiene (nunca se guarda un documento vacío).
function json_guardar($v): string {
    try { $j = json_encode($v, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR); }
    catch (JsonException $e) { fail('No se pudo guardar: hay datos que no son válidos.', 400); }
    if ($j === '' || $j === 'null') fail('No se pudo guardar: el documento quedó vacío.', 400);
    return $j;
}
function method(): string { return $_SERVER['REQUEST_METHOD'] ?? 'GET'; }
function now_ms(): int { return (int) round(microtime(true) * 1000); }
function rand_id(int $bytes = 16): string { return bin2hex(random_bytes($bytes)); }
function str_limit($v, int $n): ?string {
    if ($v === null) return null;
    $s = trim((string) $v);
    return $s === '' ? null : mb_substr($s, 0, $n);
}

// Errores inesperados: al cliente un mensaje genérico; el detalle va al log del servidor.
set_exception_handler(function (Throwable $e) {
    error_log('[revision] ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    if (!headers_sent()) { http_response_code(500); header('Content-Type: application/json; charset=utf-8'); }
    echo json_encode(['ok' => false, 'error' => 'Ocurrió un error en el servidor. Intenta de nuevo.']);
});

// ---------- Base de datos ----------
function db(): PDO {
    static $pdo = null;
    if ($pdo) return $pdo;
    $name = getenv('DB_NAME') ?: 'revision';
    $dsn = getenv('DB_SOCKET')
        ? 'mysql:unix_socket=' . getenv('DB_SOCKET') . ";dbname=$name;charset=utf8mb4"
        : 'mysql:host=' . (getenv('DB_HOST') ?: '127.0.0.1') . ';port=' . (getenv('DB_PORT') ?: '3306') . ";dbname=$name;charset=utf8mb4";
    $pdo = new PDO($dsn, getenv('DB_USER') ?: 'revision_app', getenv('DB_PASS') ?: '', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $pdo->exec("SET time_zone = '-03:00'");
    return $pdo;
}
function q(string $sql, array $p = []): PDOStatement { $st = db()->prepare($sql); $st->execute($p); return $st; }

// ---------- Sesión guardada en la base ----------
// Solo se guardan en la base las sesiones con alguien adentro. Una visita sin entrar no deja fila
// (así nadie llena la tabla con peticiones anónimas); su token CSRF va en la cookie REVCSRF (ver csrf_token()).
class DbSession implements SessionHandlerInterface {
    private array $habia = [];
    public function open($path, $name): bool { return true; }
    public function close(): bool { return true; }
    public function read($id): string|false {
        $r = q('SELECT datos FROM sesiones WHERE id = ?', [$id])->fetch();
        if ($r) $this->habia[$id] = true;
        return $r ? $r['datos'] : '';
    }
    public function write($id, $data): bool {
        if (!preg_match('/(^|;)uid\|/', $data)) {
            if (isset($this->habia[$id])) q('DELETE FROM sesiones WHERE id = ?', [$id]);
            return true;
        }
        q('INSERT INTO sesiones (id, datos, actualizado) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE datos = VALUES(datos), actualizado = VALUES(actualizado)', [$id, $data, time()]);
        return true;
    }
    public function destroy($id): bool { q('DELETE FROM sesiones WHERE id = ?', [$id]); return true; }
    public function gc($max): int|false { return q('DELETE FROM sesiones WHERE actualizado < ?', [time() - IDLE_SECONDS * 2])->rowCount(); }
}
function start_session(): void {
    session_set_save_handler(new DbSession(), true);
    session_name('REVSESS');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Strict']);
    ini_set('session.use_strict_mode', '1');
    ini_set('session.gc_probability', '1');
    ini_set('session.gc_divisor', '100');
    session_start();
    // Cierre por inactividad, validado en el servidor.
    if (!empty($_SESSION['uid']) && time() - ($_SESSION['ultimo'] ?? 0) > IDLE_SECONDS) {
        $u = $_SESSION['uid'];
        $_SESSION = [];
        session_regenerate_id(true);
        audit_server('Sesión cerrada por inactividad', ['usuario_id' => $u]);
    }
    $_SESSION['ultimo'] = time();
    if (!empty($_SESSION['uid']) && empty($_SESSION['csrf'])) $_SESSION['csrf'] = rand_id(32);
}
// Token CSRF vigente. Con sesión, el de la sesión. Sin sesión (pantalla de entrada), el de la cookie REVCSRF:
// la app lo recibe en la respuesta y lo devuelve en el encabezado; otro sitio no puede leerlo ni mandarlo.
function csrf_token(): string {
    if (!empty($_SESSION['uid'])) return $_SESSION['csrf'] ??= rand_id(32);
    static $anon = null;
    if ($anon !== null) return $anon;
    $c = $_COOKIE['REVCSRF'] ?? '';
    if (!is_string($c) || !preg_match('/^[a-f0-9]{32,64}$/', $c)) {
        $c = rand_id(32);
        if (!headers_sent()) setcookie('REVCSRF', $c, ['expires' => 0, 'path' => '/', 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Strict']);
    }
    return $anon = $c;
}

// ---------- Usuario actual y permisos ----------
function user_public(array $u): array {
    return ['id' => $u['id'], 'usuario' => $u['usuario'], 'nombre' => $u['nombre'], 'rol' => $u['rol'], 'sucursal' => $u['sucursal']];
}
function me(bool $reset = false): ?array {
    static $cache = false;
    if ($reset) $cache = false;
    if ($cache !== false) return $cache;
    $uid = $_SESSION['uid'] ?? null;
    $cache = $uid ? (q('SELECT id, usuario, nombre, rol, sucursal, clave_hash FROM usuarios WHERE id = ? AND activo = 1', [$uid])->fetch() ?: null) : null;
    return $cache;
}
function require_login(): array {
    $u = me();
    if (!$u) fail('Tu sesión terminó. Vuelve a entrar.', 401);
    return $u;
}
function require_role(array $roles): array {
    $u = require_login();
    if (!in_array($u['rol'], $roles, true)) {
        audit_server('Acceso denegado', ['resultado' => 'denegado', 'detalle' => basename($_SERVER['SCRIPT_NAME'] ?? '') . ' ' . method()]);
        fail('No tienes permiso para esta acción.', 403);
    }
    return $u;
}
// Todo cambio (POST/PUT/DELETE) debe traer el token CSRF de la sesión.
// ---------- Fotos de evidencia ----------
// Con el conteo abierto se puede quitar una foto (el auxiliar, solo las suyas). Cerrado sin aprobar, solo quien la subió
// y en la primera hora. Aprobado, nunca. $ev: fila de evidencias con creado_por y reciente (1 si tiene menos de 1 hora).
function puede_borrar_foto(array $u, string $estado, array $ev): bool {
    $suya = (string) $ev['creado_por'] === (string) $u['id'];
    if ($estado === 'abierto') return $u['rol'] !== 'auxiliar' || $suya;
    return $estado !== 'aprobado' && $suya && (int) $ev['reciente'] === 1;
}

// ---------- Topes de frecuencia ----------
// Cuenta en la tabla limites, de una vez (muchas peticiones a la vez no se pisan). Devuelve cuántas van en la ventana.
function contar_limite(string $clave, int $ventanaMs, int $suma = 1): int {
    $now = now_ms();
    if (random_int(1, 200) === 1) q('DELETE FROM limites WHERE hasta < ?', [$now]);
    $k = substr($clave, 0, 80);
    // LAST_INSERT_ID(x) deja el valor nuevo en esta conexión: cada petición lee el suyo, aunque lleguen muchas a la vez.
    $st = q('INSERT INTO limites (clave, n, hasta) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE n = LAST_INSERT_ID(IF(hasta < ?, VALUES(n), n + VALUES(n))), hasta = IF(hasta < ?, VALUES(hasta), hasta)',
        [$k, $suma, $now + $ventanaMs, $now, $now]);
    return $st->rowCount() === 1 ? $suma : (int) db()->lastInsertId();
}
// Tope por persona (o por equipo si no entró): pasado el máximo responde 429 y lo anota una vez en la bitácora.
// La app trata el 429 como una falla pasajera: conserva lo registrado y reintenta.
function frenar(string $que, int $max, int $ventanaSeg, int $suma = 1, ?string $equipo = null): void {
    $u = me();
    $quien = $u ? 'u' . $u['id'] : 'ip' . substr(hash('sha256', $equipo ?? client_ip()), 0, 16);
    $n = contar_limite("f:$que:$quien", $ventanaSeg * 1000, $suma);
    if ($n <= $max) return;
    if ($n - $suma <= $max) audit_server('Demasiadas solicitudes', ['resultado' => 'denegado', 'detalle' => "$que: más de $max en $ventanaSeg s"]);
    header('Retry-After: ' . $ventanaSeg);
    fail('Demasiadas solicitudes seguidas. Espera un momento; lo registrado queda guardado y se reintenta solo.', 429);
}
function require_csrf(): void {
    $t = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (is_string($t) && $t !== '' && hash_equals(csrf_token(), $t)) return;
    // Se devuelve el token vigente para que la app pueda reintentar sin recargar.
    // Si la sesión ya terminó (por ejemplo, por inactividad), se responde 401 para que la app pida entrar de nuevo.
    $publico = in_array(basename($_SERVER['SCRIPT_NAME'] ?? ''), ['login.php', 'setup.php', 'logout.php'], true);
    if (empty($_SESSION['uid']) && !$publico) fail('Tu sesión terminó. Vuelve a entrar.', 401, ['csrf' => csrf_token()]);
    fail('La solicitud no es válida. Recarga la página.', 403, ['csrf' => csrf_token(), 'csrf_invalido' => true]);
}
// QF y auxiliar solo ven documentos de su propia sucursal.
function can_see_doc(array $u, array $doc): bool {
    if ($u['rol'] === 'admin') return true;
    return same_branch($u['sucursal'], (string) ($doc['sucursal'] ?? ''));
}
// Misma sucursal: compara el código (ej. CL0007) si ambos lo traen; si no, el texto completo.
function same_branch(string $a, string $b): bool {
    $n = fn($s) => preg_replace('/\s+/u', ' ', mb_strtolower(trim($s)));
    $a = $n($a); $b = $n($b);
    // Sin sucursal no hay coincidencia: un usuario sin sucursal no ve nada, y un documento sin sucursal solo lo ve el administrador.
    if ($a === '' || $b === '') return false;
    $ca = preg_match('/\b[a-z]{2}\d{3,}\b/u', $a, $m1) ? $m1[0] : '';
    $cb = preg_match('/\b[a-z]{2}\d{3,}\b/u', $b, $m2) ? $m2[0] : '';
    return $ca !== '' && $cb !== '' ? $ca === $cb : $a === $b;
}

// ---------- Contraseñas ----------
function pass_problem(string $p, string $usuario = ''): string {
    $common = ['123456', '1234567', '12345678', '123456789', '111111', '000000', 'password', 'contraseña', 'contrasena', 'qwerty', 'abc123', 'admin', 'admin123', 'farmacia', 'sucursal'];
    if (mb_strlen($p) < 6) return 'La contraseña debe tener al menos 6 caracteres.';
    if (in_array(mb_strtolower($p), $common, true) || ($usuario !== '' && str_contains(mb_strtolower($p), mb_strtolower($usuario)))) return 'Esa contraseña es muy fácil de adivinar. Usa otra.';
    return '';
}

// ---------- Bitácora (solo inserción, encadenada) ----------
const AUDIT_FIELDS = ['n', 'ts_ms', 'usuario_id', 'usuario', 'nombre', 'rol', 'accion', 'doc_id', 'doc', 'sucursal', 'producto', 'sku', 'detalle', 'duracion_seg', 'resultado', 'equipo', 'ip'];
function audit_canon(array $r): string {
    $vals = [];
    foreach (AUDIT_FIELDS as $f) {
        $v = $r[$f] ?? null;
        if (in_array($f, ['n', 'ts_ms', 'duracion_seg'], true) && $v !== null) $v = (int) $v;
        $vals[] = $v;
    }
    return json_encode($vals, JSON_UNESCAPED_UNICODE);
}
function client_ip(): string {
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    return mb_substr($ip, 0, 45);
}
function equipo(): string {
    $ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
    $os = preg_match('/iPad/', $ua) ? 'iPad' : (preg_match('/iPhone/', $ua) ? 'iPhone' : (preg_match('/Android/', $ua) ? 'Android' : (preg_match('/Windows/', $ua) ? 'Windows' : (preg_match('/Mac/', $ua) ? 'Mac' : (preg_match('/Linux/', $ua) ? 'Linux' : 'Otro')))));
    $br = preg_match('/Edg\//', $ua) ? 'Edge' : (preg_match('/Chrome\//', $ua) ? 'Chrome' : (preg_match('/Safari\//', $ua) ? 'Safari' : (preg_match('/Firefox\//', $ua) ? 'Firefox' : 'Navegador')));
    return "$os · $br";
}
// Inserta un registro. Quién y desde dónde lo decide el servidor, no el cliente.
function audit_server(string $accion, array $e = []): void {
    $u = me();
    $uid = $e['usuario_id'] ?? ($u['id'] ?? null);
    if ($uid && !$u) $u = q('SELECT id, usuario, nombre, rol FROM usuarios WHERE id = ?', [$uid])->fetch() ?: null;
    $row = [
        'ts_ms' => $e['ts_ms'] ?? now_ms(),
        'usuario_id' => $u['id'] ?? null,
        'usuario' => $u['usuario'] ?? str_limit($e['usuario'] ?? null, 64),
        'nombre' => $u['nombre'] ?? null,
        'rol' => $u['rol'] ?? null,
        'accion' => mb_substr($accion, 0, 120),
        'doc_id' => str_limit($e['doc_id'] ?? null, 40),
        'doc' => str_limit($e['doc'] ?? null, 200),
        'sucursal' => str_limit($e['sucursal'] ?? null, 120),
        'producto' => str_limit($e['producto'] ?? null, 255),
        'sku' => str_limit($e['sku'] ?? null, 64),
        'detalle' => str_limit($e['detalle'] ?? null, 2000),
        'duracion_seg' => isset($e['duracion_seg']) && $e['duracion_seg'] !== null ? max(0, min(86400 * 7, (int) $e['duracion_seg'])) : null,
        'resultado' => in_array($e['resultado'] ?? 'ok', ['ok', 'denegado', 'error'], true) ? ($e['resultado'] ?? 'ok') : 'ok',
        'equipo' => equipo(),
        'ip' => client_ip(),
    ];
    $pdo = db();
    // Un registro a la vez, para que la cadena de hash no se cruce.
    $lock = q("SELECT GET_LOCK('revision_bitacora', 10) AS l")->fetch();
    try {
        $prev = q('SELECT n, hash FROM bitacora ORDER BY n DESC LIMIT 1')->fetch();
        $row['n'] = $prev ? ((int) $prev['n'] + 1) : 1;
        $row['hash_anterior'] = $prev ? $prev['hash'] : '';
        $row['hash'] = hash('sha256', $row['hash_anterior'] . audit_canon($row));
        $cols = array_keys($row);
        q('INSERT INTO bitacora (' . implode(',', $cols) . ') VALUES (' . implode(',', array_fill(0, count($cols), '?')) . ')', array_values($row));
    } finally {
        if ($lock) q("SELECT RELEASE_LOCK('revision_bitacora')");
    }
}

// ---------- Documentos ----------
// Los mapas (por id de producto) deben viajar como objetos {} aunque estén vacíos;
// PHP los convertiría en listas [] y la app perdería lo registrado.
const DOC_MAPS = ['counts', 'evid', 'review', 'recount', 'venc'];
function doc_fix_maps(array $d): array {
    foreach (DOC_MAPS as $k) {
        if (!array_key_exists($k, $d) || $d[$k] === null) continue;
        $d[$k] = (is_array($d[$k]) && $d[$k] === []) ? new stdClass() : (object) $d[$k];
    }
    return $d;
}
function doc_row_to_obj(array $r): array {
    $d = json_decode($r['datos'], true) ?: [];
    $d['id'] = $r['id'];
    $d['_version'] = (int) $r['version'];
    return $d;
}
// El auxiliar cuenta a ciegas: el servidor no le envía cantidades del sistema, precios ni revisiones.
function doc_for_user(array $d, array $u): array {
    // De los números de envío, cada uno recibe solo el suyo.
    $d['_envio'] = is_array($d['_envios'] ?? null) && is_array($d['_envios'][$u['id']] ?? null) ? array_values($d['_envios'][$u['id']]) : [];
    unset($d['_envios']);
    if ($u['rol'] !== 'auxiliar') return doc_fix_maps($d);
    foreach ($d['items'] ?? [] as $k => $it) {
        $d['items'][$k]['cantidad'] = null;
        $d['items'][$k]['precio'] = 0;
        unset($d['items'][$k]['vencimiento']); // el vencimiento lo audita la QF
    }
    // Tampoco revisiones (ni las anteriores a una reapertura), vencimientos leídos ni la observación del cierre (los audita la QF).
    unset($d['review'], $d['recount'], $d['samples'], $d['recountBy'], $d['venc'], $d['obsCierre'], $d['revisionesAnteriores'], $d['aproboQuienConto']);
    return doc_fix_maps($d);
}
// Una revisión de la QF vale solo si dice "correcta" o "corregida" y trae la observación (obligatoria).
// Número para la bitácora: sin decimales si es entero.
function fmt_n(float $n): string { return $n == floor($n) ? (string) (int) $n : rtrim(rtrim(number_format($n, 3, ',', ''), '0'), ','); }
function rev_ok($rv): bool {
    return is_array($rv) && in_array($rv['decision'] ?? '', ['correcta', 'corregida'], true) && trim((string) ($rv['obs'] ?? '')) !== '';
}
// Resumen para listar documentos sin enviar todos los productos.
function doc_resumen(array $d): array {
    $counts = (array) ($d['counts'] ?? []);
    $rev = (array) ($d['review'] ?? []);
    $old = (array) ($d['recount'] ?? []);
    $sample = [];
    foreach ($d['samples'] ?? [] as $s) foreach ($s['ids'] ?? [] as $x) $sample[$x] = true;
    $contados = 0; $unid = 0; $desv = 0; $pend = 0;
    foreach ($d['items'] ?? [] as $it) {
        $id = $it['id'] ?? '';
        $c = (float) ($counts[$id] ?? 0);
        if ($c > 0) $contados++;
        $unid += $c;
        $dif = abs($c - (float) ($it['cantidad'] ?? 0)) > 1e-9; // misma regla que la app (sin truncar decimales)
        // Desviación final: con la cantidad corregida por la QF si la hay (igual que el reporte de la app).
        $rv = $rev[$id] ?? null;
        $fin = is_array($rv) && ($rv['decision'] ?? '') === 'corregida' && is_numeric($rv['cantidad'] ?? null) ? (float) $rv['cantidad'] : $c;
        if (abs($fin - (float) ($it['cantidad'] ?? 0)) > 1e-9) $desv++;
        if (($dif || isset($sample[$id])) && !rev_ok($rev[$id] ?? null) && !isset($old[$id])) $pend++;
    }
    foreach ($d['extras'] ?? [] as $x) {
        $c = (float) ($x['cantidad'] ?? 0);
        $unid += $c;
        $rv = $rev[$x['id'] ?? ''] ?? null;
        $fin = is_array($rv) && ($rv['decision'] ?? '') === 'corregida' && is_numeric($rv['cantidad'] ?? null) ? (float) $rv['cantidad'] : $c;
        if ($fin != 0) $desv++;
        if ($c != 0) { if (!rev_ok($rev[$x['id'] ?? ''] ?? null) && !isset($old[$x['id'] ?? ''])) $pend++; }
    }
    return [
        'tipo' => $d['tipo'] ?? 'pedido', 'nombre' => $d['nombre'] ?? '', 'sucursal' => $d['sucursal'] ?? '', 'fechaSistema' => $d['fechaSistema'] ?? '', 'guia' => $d['guia'] ?? null,
        'creado' => $d['creado'] ?? null, 'creadoPor' => $d['creadoPor'] ?? '', 'finishedAt' => $d['finishedAt'] ?? null, 'contadoPor' => $d['contadoPor'] ?? '',
        'verifiedAt' => $d['verifiedAt'] ?? null, 'verifiedBy' => $d['verifiedBy'] ?? '', 'reopened' => $d['reopened'] ?? 0,
        'n_items' => count($d['items'] ?? []), 'contados' => $contados, 'unidades' => $unid, 'desviaciones' => $desv, 'pendientes' => $pend,
    ];
}
function resumen_for_user(array $r, array $u): array {
    if ($u['rol'] === 'auxiliar') unset($r['desviaciones'], $r['pendientes']);
    return $r;
}
function doc_estado(array $d): string {
    if (!empty($d['verifiedAt'])) return 'aprobado';
    if (!empty($d['finishedAt'])) return 'finalizado';
    return 'abierto';
}
