<?php
// Biblioteca común de la API: conexión, sesión segura, permisos, CSRF y bitácora.
// La configuración se lee de variables de entorno (nunca credenciales en el código):
//   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS  (o DB_SOCKET para Cloud SQL)
declare(strict_types=1);

date_default_timezone_set('America/Santiago');
ini_set('display_errors', '0');
error_reporting(E_ALL);

const IDLE_SECONDS = 1800;          // cierre de sesión tras 30 min sin uso
const MAX_SESION_SECONDS = 14 * 3600; // y a las 14 horas de haber entrado, aunque se use (un turno largo)
const MIN_CLAVE = 8;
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
    $GLOBALS['__respondio'] = true;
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
// Tope para guardar un JSON: lo que deja la base (max_allowed_packet) menos 1 MB para el resto de la consulta.
// (64 MB en MySQL 8 de Cloud SQL; 16 MB en MariaDB local.)
function json_max_guardar(): int {
    static $max = null;
    if ($max === null) $max = max(8 * 1024 * 1024, (int) (q('SELECT @@max_allowed_packet AS m')->fetch()['m'] ?? 0) - 1024 * 1024);
    return $max;
}
function json_guardar($v): string {
    try { $j = json_encode($v, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR); }
    catch (JsonException $e) { fail('No se pudo guardar: hay datos que no son válidos.', 400); }
    if ($j === '' || $j === 'null') fail('No se pudo guardar: el documento quedó vacío.', 400);
    // Por debajo de max_allowed_packet: sin esto, la base corta la conexión ("server has gone away") y se respondía 500.
    // La app trata el 413 conservando lo contado.
    if (strlen($j) > json_max_guardar()) fail('El documento es demasiado grande para guardarlo.', 413);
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
// Cada error lleva un número de referencia (ref) que la persona puede informar; en el log va con quién, qué y dónde.
set_exception_handler(function (Throwable $e) {
    $ref = substr(rand_id(6), 0, 10);
    $uid = (session_status() === PHP_SESSION_ACTIVE ? ($_SESSION['uid'] ?? '') : '') ?: '-';
    error_log("[revision] ref=$ref usuario=$uid " . ($_SERVER['REQUEST_METHOD'] ?? '-') . ' ' . substr((string) ($_SERVER['REQUEST_URI'] ?? '-'), 0, 200)
        . ' · ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    // Si ya se respondió (el error vino después, p. ej. al guardar la sesión), no se agrega un segundo JSON.
    if (!empty($GLOBALS['__respondio'])) return;
    if (!headers_sent()) { http_response_code(500); header('Content-Type: application/json; charset=utf-8'); }
    echo json_encode(['ok' => false, 'error' => "Ocurrió un error en el servidor. Intenta de nuevo. (Referencia: $ref)", 'ref' => $ref]);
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
    // Hora de Chile continental con su horario de verano/invierno (antes era fija en -03:00).
    $pdo->exec("SET time_zone = '" . (new DateTime('now', new DateTimeZone('America/Santiago')))->format('P') . "'");
    return $pdo;
}
function q(string $sql, array $p = []): PDOStatement { $st = db()->prepare($sql); $st->execute($p); return $st; }

// ---------- Sesión guardada en la base ----------
// Solo se guardan en la base las sesiones con alguien adentro. Una visita sin entrar no deja fila
// (así nadie llena la tabla con peticiones anónimas); su token CSRF va en la cookie REVCSRF (ver csrf_token()).
// validateId: con use_strict_mode, un identificador que no existe en la base (p. ej. uno elegido por un atacante)
// se reemplaza por uno nuevo.
// En la base se guarda el hash del id de sesión, no el id: quien lea la tabla (o un respaldo) no puede usar las sesiones.
function sesion_clave(string $id): string { return hash('sha256', $id); }
class DbSession implements SessionHandlerInterface, SessionUpdateTimestampHandlerInterface {
    private array $habia = [];
    public function open($path, $name): bool { return true; }
    public function close(): bool { return true; }
    public function read($id): string|false {
        $r = q('SELECT datos FROM sesiones WHERE id = ?', [sesion_clave($id)])->fetch();
        if ($r) $this->habia[$id] = true;
        return $r ? $r['datos'] : '';
    }
    public function write($id, $data): bool {
        if (!preg_match('/(^|;)uid\|/', $data)) {
            if (isset($this->habia[$id])) q('DELETE FROM sesiones WHERE id = ?', [sesion_clave($id)]);
            return true;
        }
        q('INSERT INTO sesiones (id, datos, actualizado) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE datos = VALUES(datos), actualizado = VALUES(actualizado)', [sesion_clave($id), $data, time()]);
        return true;
    }
    public function validateId($id): bool { return (bool) q('SELECT 1 FROM sesiones WHERE id = ?', [sesion_clave($id)])->fetch(); }
    public function updateTimestamp($id, $data): bool { return $this->write($id, $data); }
    public function destroy($id): bool { q('DELETE FROM sesiones WHERE id = ?', [sesion_clave($id)]); return true; }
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
    // Cierre por inactividad y vencimiento absoluto (aunque se use sin parar), validados en el servidor.
    if (!empty($_SESSION['uid'])) {
        $inactiva = time() - ($_SESSION['ultimo'] ?? 0) > IDLE_SECONDS;
        $vencida = time() - ($_SESSION['inicio'] ?? time()) > MAX_SESION_SECONDS;
        if ($inactiva || $vencida) {
            $u = $_SESSION['uid'];
            $_SESSION = [];
            session_regenerate_id(true);
            audit_server($inactiva ? 'Sesión cerrada por inactividad' : 'Sesión vencida (máximo de horas)', ['usuario_id' => $u]);
        } else $_SESSION['inicio'] ??= time();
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
    if (mb_strlen($p) < MIN_CLAVE) return 'La contraseña debe tener al menos ' . MIN_CLAVE . ' caracteres.';
    if (strlen($p) > 200) return 'La contraseña es demasiado larga (máximo 200 caracteres).';
    if (in_array(mb_strtolower($p), $common, true) || ($usuario !== '' && str_contains(mb_strtolower($p), mb_strtolower($usuario)))) return 'Esa contraseña es muy fácil de adivinar. Usa otra.';
    return '';
}

// Hash de contraseña: Argon2id si PHP lo trae (la imagen php:8.3-apache sí); si no, bcrypt con coste 12.
// Parámetros recomendados por OWASP (19 MiB, 2 pasadas): con los de PHP (64 MiB) unos pocos inicios de sesión a la vez
// agotarían la memoria de una instancia de Cloud Run. Las contraseñas antiguas se rehacen solas al entrar (login.php).
const ARGON2_OPC = ['memory_cost' => 19456, 'time_cost' => 2, 'threads' => 1];
function clave_algo(): array { return defined('PASSWORD_ARGON2ID') ? [PASSWORD_ARGON2ID, ARGON2_OPC] : [PASSWORD_BCRYPT, ['cost' => 12]]; }
function hash_clave(string $p): string { [$a, $o] = clave_algo(); return password_hash($p, $a, $o); }
function clave_rehacer(string $h): bool { [$a, $o] = clave_algo(); return password_needs_rehash($h, $a, $o); }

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
// ---------- Cadena de la bitácora: tramos archivados, verificación y sellos ----------
// Dónde parte la cadena: después del último tramo archivado (servidor/depurar.php), enlazada con su hash final.
// Los tramos deben ir seguidos desde el registro 1 y cada uno enlazar con el anterior.
function bitacora_inicio(): array {
    $n = 1; $prev = ''; $fil = 0; $k = 0;
    foreach (q('SELECT desde_n, hasta_n, hash_anterior, hash_fin, filas FROM bitacora_tramos ORDER BY desde_n')->fetchAll() as $t) {
        if ((int) $t['desde_n'] !== $n || $t['hash_anterior'] !== $prev) return ['n' => $n, 'prev' => $prev, 'archivados' => $fil, 'tramos' => $k, 'error' => 'los tramos archivados no calzan entre sí (falta o sobra un tramo)'];
        $n = (int) $t['hasta_n'] + 1; $prev = $t['hash_fin']; $fil += (int) $t['filas']; $k++;
    }
    return ['n' => $n, 'prev' => $prev, 'archivados' => $fil, 'tramos' => $k];
}
// Revisa la cadena por partes (hasta $max registros por llamada, sin cargarla entera en memoria).
// $desde: último número ya revisado en una llamada anterior (0 = empezar). Devuelve 'siguiente' si quedan registros.
function bitacora_verificar(int $desde = 0, int $max = 200000): array {
    $ini = bitacora_inicio();
    if (!empty($ini['error'])) return ['integra' => false, 'total' => $ini['archivados'], 'motivo' => $ini['error']];
    if ($desde <= $ini['n'] - 1) $desde = 0;   // lo ya revisado quedó archivado: se parte desde el tramo
    if ($desde === 0) { $esperado = $ini['n']; $prev = $ini['prev']; }
    else {
        $r = q('SELECT hash FROM bitacora WHERE n = ?', [$desde])->fetch();
        if (!$r) return ['integra' => false, 'total' => $desde, 'motivo' => 'falta un registro'];
        $esperado = $desde + 1; $prev = $r['hash'];
    }
    db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
    $st = q('SELECT ' . implode(', ', AUDIT_FIELDS) . ', hash_anterior, hash FROM bitacora WHERE n >= ? ORDER BY n ASC LIMIT ' . ($max + 1), [$esperado]);
    $bad = null; $vistos = 0; $mas = false;
    while ($r = $st->fetch()) {
        if ($vistos === $max) { $mas = true; break; }
        if ((int) $r['n'] !== $esperado) { $bad = ['motivo' => 'falta un registro', 'ts' => (int) $r['ts_ms']]; break; }
        if ($r['hash_anterior'] !== $prev || hash('sha256', $prev . audit_canon($r)) !== $r['hash']) { $bad = ['motivo' => 'el registro fue modificado', 'ts' => (int) $r['ts_ms']]; break; }
        $prev = $r['hash']; $esperado++; $vistos++;
    }
    $st->closeCursor();
    db()->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
    $total = $esperado - 1;
    $res = ['integra' => !$bad, 'total' => $total, 'archivados' => $ini['archivados'], 'tramos' => $ini['tramos']];
    if ($bad) return $res + $bad;
    if ($mas) $res['siguiente'] = $total;
    return $res;
}
// Sello: el último número y su hash. Guardado afuera (Cloud Storage con retención bloqueada, o una copia que guarde
// la empresa), permite detectar que se borraron los últimos registros o que se reescribió la cadena con acceso a la base.
function sello_actual(): array {
    $r = q('SELECT n, hash, ts_ms FROM bitacora ORDER BY n DESC LIMIT 1')->fetch();
    return ['sistema' => 'revision-sucursal', 'formato' => 1, 'n' => $r ? (int) $r['n'] : 0, 'hash' => $r ? $r['hash'] : '',
        'ts' => $r ? (int) $r['ts_ms'] : 0, 'selladoEn' => now_ms()];
}
// Compara un sello guardado afuera con la bitácora actual.
function verificar_sello($s, array $ini, int $ultimo): array {
    $n = is_array($s) && is_numeric($s['n'] ?? null) ? (int) $s['n'] : 0;
    $h = is_array($s) && is_string($s['hash'] ?? null) ? strtolower($s['hash']) : '';
    $r = ['n' => $n, 'selladoEn' => is_array($s) && is_numeric($s['selladoEn'] ?? null) ? (int) $s['selladoEn'] : null];
    if ($n < 1 || !preg_match('/^[a-f0-9]{64}$/', $h)) return $r + ['ok' => false, 'motivo' => 'el sello no es válido'];
    if ($n > $ultimo) return $r + ['ok' => false, 'motivo' => "el sello dice que había al menos $n registros y la bitácora llega a $ultimo: se borraron los últimos"];
    if ($n < $ini['n']) {
        $t = q('SELECT hash_fin FROM bitacora_tramos WHERE hasta_n = ?', [$n])->fetch();
        if (!$t) return $r + ['ok' => null, 'motivo' => 'el registro está en un tramo archivado: se revisa con el archivo de ese tramo'];
        return $r + ($t['hash_fin'] === $h ? ['ok' => true] : ['ok' => false, 'motivo' => "el tramo archivado que termina en $n no coincide con el sello"]);
    }
    $x = q('SELECT hash FROM bitacora WHERE n = ?', [$n])->fetch();
    if (!$x) return $r + ['ok' => false, 'motivo' => "falta el registro $n"];
    return $r + ($x['hash'] === $h ? ['ok' => true] : ['ok' => false, 'motivo' => "el registro $n no coincide con el sello: la bitácora fue reescrita"]);
}
// Sube un sello a Cloud Storage con la cuenta de servicio de Cloud Run (servidor de metadatos). No sobrescribe
// (ifGenerationMatch=0): con la retención bloqueada del bucket, nadie puede borrarlo ni cambiarlo antes del plazo.
function subir_gcs(string $bucket, string $nombre, string $contenido, string $tipo = 'application/json'): array {
    $meta = getenv('SELLO_META_URL') ?: 'http://metadata.google.internal';
    $gcs = getenv('SELLO_GCS_URL') ?: 'https://storage.googleapis.com';
    $tok = @file_get_contents($meta . '/computeMetadata/v1/instance/service-accounts/default/token',
        false, stream_context_create(['http' => ['header' => "Metadata-Flavor: Google\r\n", 'timeout' => 5]]));
    $tok = $tok ? (json_decode($tok, true)['access_token'] ?? '') : '';
    if ($tok === '') return ['ok' => false, 'error' => 'sin credencial de la cuenta de servicio'];
    $url = $gcs . '/upload/storage/v1/b/' . rawurlencode($bucket) . '/o?uploadType=media&ifGenerationMatch=0&name=' . rawurlencode($nombre);
    $res = @file_get_contents($url, false, stream_context_create(['http' => ['method' => 'POST', 'timeout' => 20, 'ignore_errors' => true,
        'header' => "Authorization: Bearer $tok\r\nContent-Type: $tipo\r\n", 'content' => $contenido]]));
    $code = 0;
    foreach ($http_response_header ?? [] as $h) if (preg_match('#^HTTP/\S+ (\d{3})#', $h, $m)) $code = (int) $m[1];
    return $code === 200 ? ['ok' => true] : ['ok' => false, 'error' => "Cloud Storage respondió $code"];
}

// Inserta un registro. Quién y desde dónde lo decide el servidor, no el cliente.
function audit_server(string $accion, array $e = []): void {
    // 'anonimo': no se atribuye a la sesión abierta (p. ej. un intento de entrar con otra cuenta desde una sesión abierta).
    $u = empty($e['anonimo']) ? me() : null;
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
    // Un registro a la vez, para que la cadena de hash no se cruce. Si el candado no se obtiene (o dos escriben a la
    // vez por otra vía), el número repetido choca con el índice único y se reintenta: ningún evento se pierde en silencio.
    for ($intento = 1; ; $intento++) {
        $lock = (int) (q("SELECT GET_LOCK('revision_bitacora', 10) AS l")->fetch()['l'] ?? 0) === 1;
        try {
            $prev = q('SELECT n, hash FROM bitacora ORDER BY n DESC LIMIT 1')->fetch();
            $row['n'] = $prev ? ((int) $prev['n'] + 1) : 1;
            $row['hash_anterior'] = $prev ? $prev['hash'] : '';
            $row['hash'] = hash('sha256', $row['hash_anterior'] . audit_canon($row));
            $cols = array_keys($row);
            q('INSERT INTO bitacora (' . implode(',', $cols) . ') VALUES (' . implode(',', array_fill(0, count($cols), '?')) . ')', array_values($row));
            return;
        } catch (PDOException $e) {
            // 23000 = clave repetida (otro escribió el mismo n): se reintenta con el siguiente.
            if ($e->getCode() !== '23000' || $intento >= 5) throw $e;
            usleep(random_int(5000, 40000));
        } finally {
            if ($lock) q("SELECT RELEASE_LOCK('revision_bitacora')");
        }
    }
}

// ---------- Ajustes del proceso (api/ajustes.php los cambia) ----------
const AJUSTES_DEF = ['pausaMin' => 5, 'usoMapa' => 'guia', 'recepcion' => 'lista', 'aprobar' => 'aviso'];
function ajustes_leer(): array {
    $r = q('SELECT valor FROM configuracion WHERE clave = "ajustes"')->fetch();
    $a = $r ? (json_decode($r['valor'], true) ?: []) : [];
    return [
        'pausaMin' => (int) ($a['pausaMin'] ?? AJUSTES_DEF['pausaMin']),
        'usoMapa' => ($a['usoMapa'] ?? '') === 'contar' ? 'contar' : 'guia',
        'recepcion' => ($a['recepcion'] ?? '') === 'ciega' ? 'ciega' : 'lista',
        'aprobar' => ($a['aprobar'] ?? '') === 'bloquear' ? 'bloquear' : 'aviso',
    ];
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

// ---------- Fotos ----------
// Quita los metadatos de una foto sin volver a comprimirla (no necesita GD): en JPEG los segmentos APP1-APP15 y
// comentarios; en PNG los textos, EXIF y hora; en WebP los bloques EXIF y XMP. Devuelve null si el archivo está mal formado.
function foto_sin_metadatos(string $b, string $mime): ?string {
    $len = strlen($b);
    if ($mime === 'image/jpeg') {
        // Se quitan APP1 (EXIF/XMP), APP3-APP13, APP15 y comentarios; quedan APP0 (JFIF), APP2 (perfil de color) y APP14
        // (Adobe, necesario para fotos CMYK). Se recorre también lo que viene después de cada imagen comprimida (las
        // progresivas tienen varias) y se corta en el primer fin de imagen: lo pegado después (video de "foto en
        // movimiento", segunda imagen con su EXIF) no se guarda.
        if ($len < 4 || substr($b, 0, 2) !== "\xFF\xD8") return null;
        $out = "\xFF\xD8"; $i = 2;
        while ($i + 2 <= $len) {
            if ($b[$i] !== "\xFF") return null;
            $m = ord($b[$i + 1]);
            if ($m === 0xFF) { $i++; continue; }                       // relleno
            if ($m === 0xD9) return $out . "\xFF\xD9";
            if (($m >= 0xD0 && $m <= 0xD7) || $m === 0x01) { $out .= substr($b, $i, 2); $i += 2; continue; }
            if ($i + 4 > $len) return null;
            $l = (ord($b[$i + 2]) << 8) | ord($b[$i + 3]);
            if ($l < 2 || $i + 2 + $l > $len) return null;
            $quitar = ($m >= 0xE1 && $m <= 0xEF && $m !== 0xE2 && $m !== 0xEE) || $m === 0xFE;
            if (!$quitar) $out .= substr($b, $i, 2 + $l);
            $i += 2 + $l;
            if ($m === 0xDA) {
                // Datos comprimidos: siguen hasta un marcador que no sea FF00 (byte escapado) ni RSTn.
                $j = $i;
                while (true) {
                    $j = strpos($b, "\xFF", $j);
                    if ($j === false || $j + 1 >= $len) return null;
                    $n = ord($b[$j + 1]);
                    if ($n === 0x00 || ($n >= 0xD0 && $n <= 0xD7) || $n === 0xFF) { $j += ($n === 0xFF ? 1 : 2); continue; }
                    break;
                }
                $out .= substr($b, $i, $j - $i);
                $i = $j;
            }
        }
        return null;
    }
    if ($mime === 'image/png') {
        if ($len < 8 || substr($b, 0, 8) !== "\x89PNG\r\n\x1a\n") return null;
        $out = substr($b, 0, 8); $i = 8;
        while ($i + 12 <= $len) {
            $l = unpack('N', substr($b, $i, 4))[1];
            if ($l > $len - $i - 12) return null;
            $tipo = substr($b, $i + 4, 4);
            if (!in_array($tipo, ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'], true)) $out .= substr($b, $i, 12 + $l);
            $i += 12 + $l;
            if ($tipo === 'IEND') return $out;
        }
        return null;
    }
    if ($mime === 'image/webp') {
        if ($len < 12 || substr($b, 0, 4) !== 'RIFF' || substr($b, 8, 4) !== 'WEBP') return null;
        $cuerpo = ''; $i = 12;
        $len = min($len, 8 + unpack('V', substr($b, 4, 4))[1]);  // lo que venga después del tamaño declarado no es parte
        while ($i + 8 <= $len) {
            $tipo = substr($b, $i, 4);
            $l = unpack('V', substr($b, $i + 4, 4))[1];
            $tot = 8 + $l + ($l & 1);
            if ($l > $len - $i - 8) return null;
            $chunk = substr($b, $i, min($tot, $len - $i));
            if ($tipo === 'VP8X' && $l >= 1) $chunk[8] = chr(ord($chunk[8]) & ~0x0C); // sin las marcas de EXIF (0x08) y XMP (0x04)
            if ($tipo !== 'EXIF' && $tipo !== 'XMP ') $cuerpo .= $chunk;
            $i += $tot;
        }
        return 'RIFF' . pack('V', 4 + strlen($cuerpo)) . 'WEBP' . $cuerpo;
    }
    return null;
}
