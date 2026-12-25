#!/usr/bin/env python
"""Genera el diagrama animado del circuito de datos de WR-Sensor (FEAT-0020).

Salidas (deterministas, sin dependencias mas alla de Pillow):

    docs/assets/circuito-datos.gif   animacion de 5 etapas (panel del operador)
    docs/assets/circuito-datos.png   poster estatico (fallback del README)

Uso:
    python tools/demo/render_circuito.py

El dibujo es bilingue-neutro a proposito: los rotulos son nombres de servicio y de
exchange, y la narracion vive en docs/DEMO.md / docs/DEMO.es.md.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

RAIZ = Path(__file__).resolve().parents[2]
ASSETS = RAIZ / "docs" / "assets"

W, H = 1080, 620
FPS = 25

BG = (11, 18, 32)
GRID = (22, 35, 58)
PANEL = (16, 26, 46)
BORDER = (35, 52, 82)
TEXT = (226, 232, 240)
MUTED = (148, 163, 184)
DIM = (100, 116, 139)

AZUL = (56, 189, 248)      # lecturas
VERDE = (52, 211, 153)     # persistencia
AMBAR = (245, 158, 11)     # alertas
VIOLETA = (167, 139, 250)  # realtime / panel
GRIS = (71, 85, 105)       # observabilidad

FUENTES = Path("C:/Windows/Fonts")
if not FUENTES.exists():
    FUENTES = Path("/usr/share/fonts/truetype/dejavu")


def fuente(nombre: str, tam: int) -> ImageFont.FreeTypeFont:
    candidatos = [nombre, nombre.lower(), "arial", "Arial", "DejaVuSans"]
    for c in candidatos:
        p = FUENTES / f"{c}.ttf"
        if p.exists():
            return ImageFont.truetype(str(p), tam)
    return ImageFont.load_default()


F_TITULO = fuente("arialbd", 26)
F_SUB = fuente("arial", 15)
F_NODO = fuente("arialbd", 16)
F_CHIP = fuente("arial", 13)
F_MONO = fuente("consola", 13)
F_CAPTION = fuente("arialbd", 17)
F_MICRO = fuente("arial", 11)


# --------------------------------------------------------------------------- escena

class Nodo:
    def __init__(self, nid, x, y, w, h, titulo, sub="", acento=AZUL, mono=False):
        self.id, self.x, self.y, self.w, self.h = nid, x, y, w, h
        self.titulo, self.sub, self.acento, self.mono = titulo, sub, acento, mono

    @property
    def cx(self):
        return self.x + self.w / 2

    @property
    def cy(self):
        return self.y + self.h / 2


NODOS = [
    Nodo("sim", 40, 120, 250, 70, "data-simulator", "lecturas sinteticas", AZUL),
    Nodo("reg", 40, 205, 250, 70, "sensor-registry", "config + JWT", AZUL),
    Nodo("rmq", 365, 105, 305, 80, "sensor.lecturas", "RabbitMQ · topic exchange", AMBAR),
    Nodo("ing", 365, 235, 305, 120, "ingestion-service", "4 particiones · dedupe · severidad", VERDE),
    Nodo("db", 775, 105, 265, 80, "TimescaleDB", "lectura (hypertable)", VERDE),
    Nodo("out", 775, 205, 265, 60, "outbox_alerta", "retry · sin perdida", AMBAR, mono=True),
    Nodo("alq", 775, 292, 265, 62, "sensor.alertas", "evento de cambio", AMBAR, mono=True),
    Nodo("ale", 775, 372, 265, 70, "alerting-service", "histeresis + debounce", AMBAR),
    Nodo("gw", 470, 470, 305, 64, "api-gateway → SPA", "panel del operador", VIOLETA),
    Nodo("qapi", 790, 470, 250, 64, "query-api", "historico keyset + WS", VIOLETA),
]

OBS = [
    ("ingestion/resiliencia", "estado del circuit breaker"),
    ("X-Correlation-Id", "traza de punta a punta"),
    ("outbox / DLQ", "contadores y reintentos"),
]

# aristas: (desde, hasta, puntos, acento, etiqueta, posicion_de_la_etiqueta)
ARISTAS = [
    ("sim", "rmq", [(290, 150), (365, 140)], AZUL, "lectura", (322, 128)),
    ("reg", "rmq", [(290, 240), (330, 240), (330, 185), (365, 185)], AZUL, "", None),
    ("rmq", "ing", [(517, 185), (517, 235)], AZUL, "lectura.*", (560, 208)),
    ("ing", "db", [(670, 262), (730, 262), (730, 140), (775, 140)], VERDE, "INSERT", (700, 244)),
    ("ing", "alq", [(670, 320), (730, 320), (775, 320)], AMBAR, "evento", (700, 336)),
    ("alq", "ale", [(907, 354), (907, 372)], AMBAR, "", None),
    ("ale", "gw", [(907, 442), (907, 458), (620, 458), (620, 470)], VIOLETA, "WS", (660, 444)),
    ("db", "qapi", [(1040, 165), (1062, 165), (1062, 502), (1042, 502)], VIOLETA, "", None),
]

ETAPAS = [
    (AZUL, "1 · El rio se mide", "data-simulator publica lecturas cada 30 s en sensor.lecturas"),
    (AZUL, "2 · La ingesta ordena", "cada sensor cae siempre en la misma particion (p0..p3)"),
    (VERDE, "3 · Se guarda y se decide", "lectura + severidad en TimescaleDB; el evento va al outbox"),
    (AMBAR, "4 · Solo si cambio de verdad", "hysteresis: NORMAL → WARNING publica un evento, no una tormenta"),
    (VIOLETA, "5 · El operador lo ve", "alerting empuja por WebSocket; query-api sirve el historico"),
]

# frames por etapa (el ultimo incluye el hold final)
FRAMES_ETAPA = [14, 14, 14, 16, 16]


def ruta_larga(puntos):
    """Longitudes acumuladas de un poli-linea."""
    largos = [0.0]
    for (x0, y0), (x1, y1) in zip(puntos, puntos[1:]):
        largos.append(largos[-1] + math.hypot(x1 - x0, y1 - y0))
    return largos


def punto_en_ruta(puntos, largos, frac):
    objetivo = largos[-1] * min(max(frac, 0.0), 1.0)
    for i in range(len(puntos) - 1):
        if largos[i] <= objetivo <= largos[i + 1]:
            tramo = largos[i + 1] - largos[i] or 1.0
            k = (objetivo - largos[i]) / tramo
            (x0, y0), (x1, y1) = puntos[i], puntos[i + 1]
            return x0 + (x1 - x0) * k, y0 + (y1 - y0) * k
    return puntos[-1]


def flecha(d, puntos, color, ancho=2):
    d.line(puntos, fill=color, width=ancho, joint="curve")
    (x0, y0), (x1, y1) = puntos[-2], puntos[-1]
    ang = math.atan2(y1 - y0, x1 - x0)
    largo, alfa = 9, 0.42
    d.polygon(
        [
            (x1, y1),
            (x1 - largo * math.cos(ang - alfa), y1 - largo * math.sin(ang - alfa)),
            (x1 - largo * math.cos(ang + alfa), y1 - largo * math.sin(ang + alfa)),
        ],
        fill=color,
    )


def mezcla(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def panel(d, x, y, w, h, color, resplandor=0):
    if resplandor:
        halo = mezcla(PANEL, color, 0.16 * resplandor)
        d.rounded_rectangle([x - 4, y - 4, x + w + 4, y + h + 4], 14, fill=halo)
    d.rounded_rectangle([x, y, x + w, y + h], 12, fill=PANEL, outline=mezcla(BORDER, color, 0.35 + 0.45 * resplandor), width=2)


def texto_centrado(d, cx, y, texto, font, color):
    caja = d.textbbox((0, 0), texto, font=font)
    d.text((cx - (caja[2] - caja[0]) / 2, y), texto, font=font, fill=color)


def escena_base(d, activos_aristas, focos, etapa):
    """Dibuja todo lo estatico. `focos` marca nodos encendidos (0..1)."""
    color_etapa = ETAPAS[etapa][0]

    # grilla
    for x in range(0, W, 40):
        d.line([(x, 0), (x, H)], fill=GRID)
    for y in range(0, H, 40):
        d.line([(0, y), (W, y)], fill=GRID)

    # encabezado
    d.text((40, 24), "WR-Sensor", font=F_TITULO, fill=TEXT)
    caja = d.textbbox((40, 24), "WR-Sensor", font=F_TITULO)
    d.text((caja[2] + 12, 32), "water-level telemetry · data flow + observability",
           font=F_SUB, fill=MUTED)
    d.line([(40, 62), (W - 40, 62)], fill=BORDER)

    # zona de observabilidad
    d.text((40, 446), "OBSERVABILITY", font=F_MICRO, fill=GRIS)
    for i, (nombre, detalle) in enumerate(OBS):
        y = 462 + i * 31
        panel(d, 40, y, 250, 27, GRIS, 0.5 if etapa in (2, 4) and i != 1 else 0)
        d.text((54, y + 3), nombre, font=fuente("arialbd", 10), fill=TEXT)
        d.text((54, y + 14), detalle, font=fuente("arial", 9), fill=DIM)

    # aristas
    for (a, b, puntos, color, etiqueta, etiqueta_pos) in ARISTAS:
        clave = (a, b)
        activa = clave in activos_aristas
        trazo = color if activa else mezcla(BORDER, color, 0.25)
        flecha(d, puntos, trazo, 3 if activa else 2)
        if etiqueta and etiqueta_pos:
            mx, my = etiqueta_pos
            caja = d.textbbox((0, 0), etiqueta, font=F_MICRO)
            ancho = caja[2] - caja[0]
            d.rectangle([mx - ancho / 2 - 4, my - 8, mx + ancho / 2 + 4, my + 8], fill=BG)
            d.text((mx - ancho / 2, my - 5), etiqueta, font=F_MICRO,
                   fill=(color if activa else DIM))

    # nodos
    for n in NODOS:
        foco = focos.get(n.id, 0.0)
        acento = n.acento if foco > 0 else mezcla(BORDER, n.acento, 0.35)
        panel(d, n.x, n.y, n.w, n.h, n.acento, foco)
        # barra de acento
        d.rounded_rectangle([n.x, n.y, n.x + n.w, n.y + 4], 2, fill=acento)
        d.text((n.x + 14, n.y + 14), n.titulo, font=(F_MONO if n.mono else F_NODO),
               fill=NODO_texto(foco))
        if n.sub:
            d.text((n.x + 14, n.y + 36), n.sub, font=F_CHIP, fill=MUTED)

    # etiquetas de zona
    d.text((40, 100), "FIELD", font=F_MICRO, fill=GRIS)
    d.text((365, 88), "BROKER", font=F_MICRO, fill=GRIS)
    d.text((775, 88), "STATE", font=F_MICRO, fill=GRIS)
    d.text((470, 452), "OPERATOR VIEW", font=F_MICRO, fill=GRIS)

    # pie / caption
    d.line([(40, 558), (W - 40, 558)], fill=BORDER)
    d.text((40, 566), ETAPAS[etapa][1], font=F_CAPTION, fill=ETAPAS[etapa][0])
    d.text((40, 591), ETAPAS[etapa][2], font=F_CHIP, fill=MUTED)
    # progreso
    x = W - 40 - (len(ETAPAS) * 26)
    for i in range(len(ETAPAS)):
        relleno = color_etapa if i == etapa else BORDER
        d.rounded_rectangle([x + i * 26, 578, x + i * 26 + 18, 584], 3, fill=relleno)


def NODO_texto(foco):
    return mezcla(MUTED, TEXT, min(1.0, 0.35 + foco))


def paquete(d, x, y, color, escala=1.0):
    halo = int(10 * escala)
    d.ellipse([x - halo, y - halo, x + halo, y + halo], fill=mezcla(BG, color, 0.28))
    d.ellipse([x - 5 * escala, y - 5 * escala, x + 5 * escala, y + 5 * escala], fill=color)


def dibujar_frame(etapa: int, t: float) -> Image.Image:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    focos = {}
    activos = set()
    paquetes = []

    def encender(*ids, valor=1.0):
        for i in ids:
            focos[i] = max(focos.get(i, 0.0), valor)

    if etapa == 0:  # publicar lectura
        activos.add(("sim", "rmq"))
        encender("sim", valor=1.0)
        encender("rmq", valor=0.5 * t)
        paquetes.append(((290, 155), (365, 145), AZUL))
    elif etapa == 1:  # ruteo a particiones
        activos.add(("rmq", "ing"))
        encender("rmq", valor=0.7)
        encender("ing", valor=t)
        paquetes.append(((517, 185), (517, 235), AZUL))
    elif etapa == 2:  # persistencia + outbox
        activos.update({("ing", "db"), ("ing", "alq")})
        encender("ing", valor=1.0)
        encender("db", valor=t)
        encender("out", valor=t)
        paquetes.append(((670, 262), (730, 262), (730, 140), (775, 140), VERDE))
        paquetes.append(((670, 320), (730, 320), (775, 320), AMBAR))
    elif etapa == 3:  # alerta con histeresis
        activos.update({("ing", "alq"), ("alq", "ale")})
        encender("alq", valor=1.0)
        encender("ale", valor=t)
        encender("out", valor=0.6)
        paquetes.append(((907, 354), (907, 372), AMBAR))
    else:  # push al panel
        activos.update({("ale", "gw"), ("db", "qapi")})
        encender("ale", valor=1.0)
        encender("gw", valor=t)
        encender("qapi", valor=t)
        encender("db", valor=0.6)
        paquetes.append(((907, 442), (907, 458), (620, 458), (620, 470), VIOLETA))
        paquetes.append(((1040, 165), (1062, 165), (1062, 502), (1042, 502), VIOLETA))

    escena_base(d, activos, focos, etapa)

    for camino in paquetes:
        *puntos, color = camino
        puntos = list(puntos)
        largos = ruta_larga(puntos)
        # dos paquetes desfasados para dar sensacion de flujo continuo
        for desfase in (0.0, 0.55):
            frac = (t * 1.35 + desfase) % 1.0
            px, py = punto_en_ruta(puntos, largos, frac)
            paquete(d, px, py, color)

    return img


def main() -> None:
    ASSETS.mkdir(parents=True, exist_ok=True)

    frames = []
    for etapa, cantidad in enumerate(FRAMES_ETAPA):
        for i in range(cantidad):
            t = i / max(1, cantidad - 1)
            frames.append(dibujar_frame(etapa, t))

    # poster: etapa 2 (persistencia) al 80 %
    poster = dibujar_frame(2, 0.8)
    poster.save(ASSETS / "circuito-datos.png", optimize=True)

    # GIF: paleta global compartida + disposal=1 para que cada frame guarde solo el delta
    base = frames[2].quantize(colors=128, method=Image.Quantize.MEDIANCUT)
    paletizados = [f.quantize(palette=base, dither=Image.Dither.NONE) for f in frames]
    paletizados[0].save(
        ASSETS / "circuito-datos.gif",
        save_all=True,
        append_images=paletizados[1:],
        duration=90,
        loop=0,
        optimize=True,
        disposal=1,
    )
    print(f"GIF  {len(frames)} frames -> {(ASSETS / 'circuito-datos.gif').stat().st_size / 1024:.0f} KB")
    print(f"PNG  -> {(ASSETS / 'circuito-datos.png').stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
