<?php
// Inicio de sesión con bloqueo temporal tras intentos fallidos. Mensaje igual exista o no el usuario.
declare(strict_types=1);
require __DIR__ . '/_init.php';
if (method() !== 'POST') fail('Método no permitido.', 405);
$in = json_in();
$usuario = mb_strtolower(trim((string) ($in['usuario'] ?? '')));
$clave = (string) ($in['clave'] ?? '');
if ($usuario === '' || $clave === '') fail('Ingresa usuario y contraseña.');
$usuario = mb_substr($usuario, 0, 64);
// Bloqueo temporal por usuario + equipo (IP) y por IP. Así, quien no conoce la clave no puede dejar sin acceso
// a otra persona desde otro lugar, y tampoco probar claves en muchas cuentas. Las claves se guardan como hash
// (no queda en la base lo que alguien escribió en "usuario"). En intentos_login, bloqueado_hasta > 0 es un bloqueo
// vigente hasta esa hora; un valor negativo es el fin de la ventana en que se cuentan los intentos (-ms).
$ip = client_ip();
$now = now_ms();
// Se busca primero el usuario: los contadores usan su id, así "ádmin" o "ADMIN" (la base no distingue tildes ni
// mayúsculas) cuentan como la misma cuenta y no sirven para esquivar el tope.
$u = q('SELECT id, usuario, nombre, rol, sucursal, clave_hash FROM usuarios WHERE usuario = ? AND activo = 1', [$usuario])->fetch();
$cuenta = $u ? 'id:' . $u['id'] : 'txt:' . $usuario;
// En IPv6 cada equipo tiene muchas direcciones: se cuenta por red (/64).
$red = str_contains($ip, ':') && ($bin = @inet_pton($ip)) !== false ? bin2hex(substr($bin, 0, 8)) . '::/64' : $ip;
$kU = 'u:' . substr(hash('sha256', $cuenta . '|' . $red), 0, 40);
$kI = 'ip:' . substr(hash('sha256', $red), 0, 40);
$kC = 'c:' . substr(hash('sha256', $cuenta), 0, 40);
// La IP sirve para bloquear solo si es la del cliente: si es interna (balanceador de Cloud Run 169.254.x, balanceadores
// de Google 35.191.x / 130.211.0-3.x, o una red privada), la comparten todos y bloquearla dejaría a todos sin acceso.
$ipUtil = $ip !== '' && filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE) !== false
    && !preg_match('/^(169\.254\.|35\.191\.|130\.211\.[0-3]\.)/', $ip);
// Cada intento cuesta (la clave se verifica con Argon2id, lento a propósito): tope de 120 por minuto por equipo (holgado por si varias sucursales salen a internet por la misma IP), si la IP es la del cliente.
if ($ipUtil) frenar('login', 120, 60, 1, $red);   // en IPv6, por red /64
if (random_int(1, 50) === 1) q('DELETE FROM intentos_login WHERE (bloqueado_hasta > 0 AND bloqueado_hasta < ?) OR (bloqueado_hasta < 0 AND -bloqueado_hasta < ?) OR (usuario NOT LIKE "u:%" AND usuario NOT LIKE "ip:%" AND usuario NOT LIKE "c:%")', [$now, $now]);
$hastaDe = function (string $k) use ($now): int {
    $b = (int) (q('SELECT bloqueado_hasta FROM intentos_login WHERE usuario = ?', [$k])->fetchColumn() ?: 0);
    return $b > $now ? $b : 0;
};
$hasta = max($hastaDe($kU), $ipUtil ? $hastaDe($kI) : 0, $hastaDe($kC));
if ($hasta > $now) {
    // Una vez por minuto por cuenta y equipo: los reintentos durante el bloqueo no llenan la bitácora.
    if (contar_limite('a:bloq:' . $kU, 60000) === 1) audit_server('Inicio de sesión bloqueado', ['anonimo' => true, 'usuario' => $u ? $u['usuario'] : '(usuario desconocido)', 'resultado' => 'denegado', 'detalle' => 'demasiados intentos fallidos']);
    fail('Demasiados intentos fallidos. Espera ' . (int) ceil(($hasta - $now) / 60000) . ' min y vuelve a intentar.', 429);
}
// Se verifica igual aunque el usuario no exista, para no revelar cuáles existen por el tiempo de respuesta.
// (Hash de una clave al azar, del mismo tipo que los reales, para que tarde lo mismo. gitleaks:allow)
$falso = defined('PASSWORD_ARGON2ID') ? '$argon2id$v=19$m=19456,t=2,p=1$SEhmZzNzQ05HcW1rRnUvMw$M3eBSmtIyU4hlhSE8RDXAjT3Nn6pjdKIZJvsKMQE7f8' : '$2y$12$BeqCztbsMnX3d9GwUwvdv.IMPPTZdBjtlnF/yXpPT4d7RTjy0Izoe';
$ok = password_verify($clave, $u['clave_hash'] ?? $falso);
if (!$u || !$ok) {
    // Suma en la base, de una vez (sin leer y luego escribir: muchas peticiones a la vez no se pisan).
    // La ventana corre desde el primer fallo; al llegar al máximo se bloquea.
    $sumar = function (string $k, int $max, int $bloqueo, int $ventana) use ($now): array {
        q('INSERT INTO intentos_login (usuario, intentos, bloqueado_hasta) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE
             intentos = IF(bloqueado_hasta > ?, intentos, IF(bloqueado_hasta < 0 AND -bloqueado_hasta > ?, intentos + 1, 1)),
             bloqueado_hasta = IF(bloqueado_hasta > ?, bloqueado_hasta, IF(bloqueado_hasta < 0 AND -bloqueado_hasta > ?, bloqueado_hasta, ?))',
            [$k, -($now + $ventana), $now, $now, $now, $now, -($now + $ventana)]);
        $n = (int) q('SELECT intentos FROM intentos_login WHERE usuario = ?', [$k])->fetchColumn();
        $bloq = $n >= $max && q('UPDATE intentos_login SET intentos = 0, bloqueado_hasta = ? WHERE usuario = ? AND bloqueado_hasta <= 0', [$now + $bloqueo, $k])->rowCount() > 0;
        return [$n, $bloq];
    };
    [$n, $bU] = $sumar($kU, MAX_INTENTOS, BLOQUEO_MS, VENTANA_MS);
    $bI = $ipUtil && $sumar($kI, MAX_INTENTOS_IP, BLOQUEO_IP_MS, VENTANA_MS)[1];
    $bC = $sumar($kC, MAX_INTENTOS_CUENTA, BLOQUEO_CUENTA_MS, VENTANA_MS)[1];
    // En la bitácora va el usuario solo si existe (lo escrito al azar no se guarda para siempre).
    // Con usuario desconocido (nombres al azar), a lo más 5 por minuto por equipo; los bloqueos siempre se anotan.
    if ($u || $bU || $bI || $bC || contar_limite('a:desc:' . $kI, 60000) <= 5)
    audit_server('Inicio de sesión fallido', ['anonimo' => true, 'usuario' => $u ? $u['usuario'] : '(usuario desconocido)', 'resultado' => 'denegado',
        'detalle' => "intento $n" . ($bU ? ' · bloqueado 5 min en este equipo' : '') . ($bI ? ' · equipo bloqueado 15 min por intentos en varias cuentas' : '') . ($bC ? ' · cuenta bloqueada 15 min por intentos desde varios lugares' : '')]);
    fail($bU || $bI || $bC ? 'Demasiados intentos fallidos. Espera unos minutos y vuelve a intentar.' : 'Usuario o contraseña incorrectos.', 401);
}
q('DELETE FROM intentos_login WHERE usuario IN (?, ?)', [$kU, $kC]);
if (clave_rehacer($u['clave_hash'])) q('UPDATE usuarios SET clave_hash = ? WHERE id = ?', [hash_clave($clave), $u['id']]);
session_regenerate_id(true);
$_SESSION['uid'] = $u['id'];
$_SESSION['inicio'] = time();
$_SESSION['csrf'] = rand_id(32);
me(true);
audit_server('Inicio de sesión');
out(['ok' => true, 'usuario' => user_public($u), 'csrf' => csrf_token()]);
