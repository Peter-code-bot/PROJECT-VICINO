"""Fotografia el simulador hasta 22 s y dice desde cuando se ve la pantalla final.
TEMPORAL. uso: mirar-iphone.py <udid> <hora de arranque> <nombre> <carpeta>"""
import base64
import os
import struct
import subprocess
import sys
import time

udid, t0, nombre, carpeta = sys.argv[1], float(sys.argv[2]), sys.argv[3], sys.argv[4]


def correr(*orden):
    subprocess.run(orden, check=True, capture_output=True)


def foto(i):
    png, bmp = (os.path.join(carpeta, f"{nombre}-{i}.{ext}") for ext in ("png", "bmp"))
    t = time.time() - t0
    correr("xcrun", "simctl", "io", udid, "screenshot", png)
    correr("sips", "-Z", "240", "-s", "format", "bmp", png, "--out", bmp)
    with open(bmp, "rb") as f:
        b = f.read()
    inicio = struct.unpack_from("<I", b, 10)[0]
    ancho, alto = struct.unpack_from("<ii", b, 18)
    paso = struct.unpack_from("<H", b, 28)[0] // 8
    fila = (ancho * paso + 3) // 4 * 4
    filas = [b[inicio + y * fila : inicio + y * fila + ancho * paso] for y in range(abs(alto))]
    if alto > 0:
        filas.reverse()
    # Sin la barra de estado: el reloj cambia.
    return t, b"".join(filas[int(abs(alto) * 0.08) :]), paso, png


def parecido(a, b, paso):
    if len(a) != len(b):
        return 0.0
    iguales = sum(all(abs(a[i + c] - b[i + c]) <= 12 for c in range(3)) for i in range(0, len(a), paso))
    return iguales / (len(a) // paso)


fotos = []
while time.time() - t0 < 22:
    fotos.append(foto(len(fotos)))
    time.sleep(0.5)
final = fotos[-1]
notas = [parecido(f[1], final[1], f[2]) for f in fotos]
desde = len(fotos) - 1
while desde > 0 and notas[desde - 1] >= 0.985:
    desde -= 1
segundos = round(fotos[desde][0], 1)
print(f"{nombre}: pantalla final a la vista desde {segundos} s | " + " ".join(f"{f[0]:.1f}s={n:.0%}" for f, n in zip(fotos, notas)))
with open(os.path.join(carpeta, f"{nombre}.segundos"), "w") as f:
    f.write(str(segundos))
for etiqueta, f in (("a-los-4s", next(f for f in fotos if f[0] >= 4)), ("final", final)):
    jpg = f[3].replace(".png", ".jpg")
    correr("sips", "-Z", "420", "-s", "format", "jpeg", "-s", "formatOptions", "40", f[3], "--out", jpg)
    with open(jpg, "rb") as imagen:
        print(f"IMG iphone-{nombre}-{etiqueta} {base64.b64encode(imagen.read()).decode()}")
