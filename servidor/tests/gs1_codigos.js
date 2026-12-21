// Lectura de códigos: un EAN/UPC común que empieza con 01 o 00 no debe leerse como GS1 (antes se cortaba el código).
// Uso: node servidor/tests/gs1_codigos.js   (debe decir 0 FALLA)
require('../../gs1.js');
const { parse } = globalThis.GS1;
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
for (const c of ['012345678905', '0012345678905', '010203', '01234567', '00123456789012']) ok(parse(c) === null, `"${c}" es un código común, no GS1`);
let r = parse('0107800038041210');
ok(r && r.gtin === '07800038041210', 'GS1 con solo GTIN (01 + 14 dígitos)');
r = parse('0107800038041210' + '17270131' + '10CF2411');
ok(r && r.gtin === '07800038041210' && r.lote === 'CF2411' && r.vencimiento === '2027-01-31', 'GS1 con GTIN, vencimiento y lote: ' + JSON.stringify(r));
r = parse('(01)07800038041210(17)270131(10)CF2411');
ok(r && r.lote === 'CF2411', 'GS1 con paréntesis (texto impreso)');
console.log(fails ? fails + ' FALLA' : '0 FALLA'); process.exit(fails ? 1 : 0);
