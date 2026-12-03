# Guía de despacho de EJEMPLO en PDF (datos ficticios), con el mismo orden de columnas que el PDF de Acepta
# y su copia "CEDIBLE" en la segunda página. Uso: python3 guia_pdf.py salida.pdf
import sys
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
pdfmetrics.registerFont(TTFont('V', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
pdfmetrics.registerFont(TTFont('VB', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'))
ITEMS = [('930300001', '100990', 'CEFALMIN COMPRIMIDOS X20', 12, 'CF2411', '31.01.2027', 3990),
         ('930300001', '100995', 'NAPROXENO COMPRIMIDOS', 10, 'NX7781', '30.06.2027', 2490),
         ('930300001', '101302', 'PARACETAMOL 500 MG X16 COMP', 30, 'P5521', '31.05.2027', 990),
         ('930300002', '100245', 'INSULINA GLARGINA 100 UI/ML LAPICERA', 6, 'IG2201', '28.02.2027', 38900),
         ('930300003', '103001', 'ALCOHOL GEL 250 ML', 40, 'AG0915', '31.01.2028', 1290),
         ('930300003', '999001', 'PRODUCTO NUEVO QUE NO ESTA EN EL MAESTRO', 5, 'LT01', '30.12.3000', 1500)]
miles = lambda n: f'{n:,}'.replace(',', '.')
W, H = letter
c = canvas.Canvas(sys.argv[1], pagesize=letter)
for copia in (False, True):
    y = H - 40
    c.setFont('VB', 10); c.drawCentredString(W / 2 - 60, y, 'FARMACIA DE EJEMPLO S.A.'); c.drawRightString(W - 30, y, 'R.U.T.: 76.000.000-0')
    y -= 16; c.drawRightString(W - 30, y, 'GUÍA DE DESPACHO'); y -= 12; c.drawRightString(W - 30, y, 'ELECTRÓNICA')
    y -= 16; c.drawRightString(W - 30, y, 'Nº 999902')
    c.setFont('V', 8); y -= 14; c.drawCentredString(W / 2 - 60, y, 'Sucursal: CD01')
    y -= 18; c.drawString(30, y, 'SEÑOR(ES)  :  FARMACIA DE EJEMPLO S.A.'); c.drawString(360, y, 'CLIENTE N°   :  CL0099')
    y -= 12; c.drawString(30, y, 'DIRECCION  :  CALLE EJEMPLO 123')
    y -= 18; c.drawString(60, y, 'Indicador de Traslado'); c.drawString(420, y, 'Fecha de Emisión')
    y -= 11; c.drawString(60, y, 'Traslado interno'); c.drawString(430, y, '18/11/2026')
    y -= 16; c.drawString(30, y, 'Documento Referenciado'); y -= 11; c.drawString(30, y, 'Entrega: 30100002')
    y -= 20; cols = [30, 95, 150, 330, 375, 425, 480, 540]
    for x, t in zip(cols, ['N° Carton', 'Código', 'Descripción', 'Cantidad', 'Lote', 'Vencimiento', '$ Unitario', 'Total']): c.drawString(x, y, t)
    for carton, cod, nom, q, lote, venc, pu in ITEMS:
        y -= 13
        c.drawString(cols[0], y, carton); c.drawString(cols[1], y, cod); c.drawString(cols[2], y, nom[:34])
        c.drawRightString(cols[3] + 30, y, str(q)); c.drawString(cols[4], y, lote); c.drawString(cols[5], y, venc)
        c.drawRightString(cols[6] + 40, y, miles(pu)); c.drawRightString(cols[7] + 40, y, miles(q * pu))
    neto = sum(q * pu for *_, q, _l, _v, pu in ITEMS); iva = round(neto * 0.19)
    y -= 26; c.drawString(400, y, 'VALOR NETO :'); c.drawRightString(580, y, miles(neto))
    y -= 12; c.drawString(400, y, 'I.V.A. (19%) :'); c.drawRightString(580, y, miles(iva))
    y -= 12; c.drawString(400, y, 'TOTAL :'); c.drawRightString(580, y, miles(neto + iva))
    if copia: y -= 30; c.drawRightString(W - 30, y, 'CEDIBLE CON SU FACTURA.')
    c.drawRightString(W - 30, 30, 'PÁGINA 1 DE 1'); c.showPage()
c.save()
