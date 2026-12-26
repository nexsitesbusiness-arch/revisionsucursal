<?php
// Arranque común de cada endpoint de la API.
declare(strict_types=1);
$lib = is_file(__DIR__ . '/../servidor/lib.php') ? __DIR__ . '/../servidor/lib.php' : __DIR__ . '/../../servidor/lib.php';
require $lib;
security_headers();
// Los parámetros de la URL son siempre textos (?desde[]=… no se acepta: antes provocaba un error 500).
foreach ($_GET as $v) if (!is_string($v)) fail('Parámetro no válido.', 400);
start_session();
if (method() !== 'GET') require_csrf();
