#!/usr/bin/env python3
"""Dibuja las ilustraciones isométricas de la landing (server/landing/*.svg).

    pip install fonttools
    python3 server/landing/fuente/ciudad.py

Todo está en metros de maqueta: x va hacia abajo a la derecha, y hacia abajo a
la izquierda, z hacia arriba. Se ven la cara de y mayor (izquierda) y la de x
mayor (derecha). Los objetos se ordenan solos, de atrás hacia adelante.
"""
import math, os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

AQUI = os.path.dirname(os.path.abspath(__file__))
SALIDA = os.path.dirname(AQUI)
LETRA = TTFont(os.path.join(AQUI, '../../../flyer/fuente/codigo/fonts/Poppins-800.ttf'))
S = 10                       # píxeles por metro
C30 = math.cos(math.pi / 6)

TINTA, AZUL, MARCA, CIELO, AMARILLO = '#0B2239', '#1668C4', '#2580CF', '#71BCFF', '#F5C542'
VERDE = '#1F8A4F'
LEJOS = '#7FA3C6'            # contorno de lo que acompaña; la tinta es de lo que importa
VIDRIO = '#23415E'


def n(v):
    return f'{v:.1f}'.rstrip('0').rstrip('.').replace('-0.', '-.').replace('0.', '.', 1) if abs(v) < 1 else f'{v:.1f}'.rstrip('0').rstrip('.')


def P(x, y, z=0):
    return (x - y) * C30 * S, (x + y) * S / 2 - z * S


def camino(pts, cerrar=True):
    q = [P(*p) for p in pts]
    d = f'M{n(q[0][0])} {n(q[0][1])}' + ''.join(f'L{n(a)} {n(b)}' for a, b in q[1:])
    return d + ('Z' if cerrar else '')


def forma(pts, relleno, borde=None, grosor=1, extra=''):
    b = f' stroke="{borde}" stroke-width="{grosor}"' if borde else ''
    d = pts if isinstance(pts, str) else camino(pts)
    return f'<path d="{d}" fill="{relleno}"{b}{extra}/>'


def cara_y(x0, x1, y, z0, z1):
    return [(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)]


def cara_x(x, y0, y1, z0, z1):
    return [(x, y0, z0), (x, y1, z0), (x, y1, z1), (x, y0, z1)]


def tapa(x0, x1, y0, y1, z):
    return [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)]


def caja(x0, y0, z0, w, d, h, arriba, izq, der, borde=None, grosor=1):
    x1, y1, z1 = x0 + w, y0 + d, z0 + h
    return (forma(cara_y(x0, x1, y1, z0, z1), izq, borde, grosor)
            + forma(cara_x(x1, y0, y1, z0, z1), der, borde, grosor)
            + forma(tapa(x0, x1, y0, y1, z1), arriba, borde, grosor))


def matriz(cara, x, y, z):
    """Del plano (derecha, arriba) de una cara al papel, con origen en (x, y, z)."""
    a, b = (C30, .5) if cara == 'y' else (C30, -.5)
    if cara == 'z':
        a, b = C30, .5
    ox, oy = P(x, y, z)
    return a * S, b * S, 0, -S, ox, oy


def disco(cara, x, y, z, r, relleno, borde=None, grosor=.1):
    m = matriz(cara, x, y, z)
    b = f' stroke="{borde}" stroke-width="{grosor}"' if borde else ''
    return f'<circle r="{r}" fill="{relleno}"{b} transform="matrix({" ".join(n(v) for v in m)})"/>'


def letrero(texto, cara, x, y, z, alto, color):
    """Texto en contornos, centrado en (x, y, z): un SVG suelto no carga la letra."""
    g, cm, u = LETRA.getGlyphSet(), LETRA.getBestCmap(), LETRA['head'].unitsPerEm
    k = alto / (u * .7)
    ancho = sum(g[cm[ord(c)]].width for c in texto) * k
    a, b, c_, d, e, f = matriz(cara, x, y, z)
    pluma = SVGPathPen(g, ntos=lambda v: n(v))
    cur = -ancho / 2
    for c in texto:
        gl = g[cm[ord(c)]]
        gl.draw(TransformPen(pluma, (a * k, b * k, c_ * k, d * k,
                                     e + a * cur, f + b * cur - d * alto / 2 * 1)))
        cur += gl.width * k
    return f'<path d="{pluma.getCommands()}" fill="{color}"/>'


class Escena:
    def __init__(self, X=1e9):
        self.X = X
        self.piso, self.cosas, self.encima = [], [], []

    def pon(self, x0, y0, x1, y1, h, dibujo, z0=0):
        self.cosas.append(((x0, y0, z0, x1, y1, h), dibujo))

    def sombra(self, x0, y0, x1, y1, h, k=.42, base=0):
        """El sol viene de la izquierda: la sombra cae a la derecha, sobre el piso."""
        dx, dy = h * k, -h * k
        q = [(x0, y1), (x1, y1), (x1 + dx, y1 + dy), (x1 + dx, y0 + dy), (x0 + dx, y0 + dy), (x0, y0)]
        # recortada al borde de la maqueta
        for eje, lim, signo in ((0, self.X, 1), (1, 0, -1)):
            r = []
            for a, b in zip(q, q[1:] + q[:1]):
                ia, ib = signo * (a[eje] - lim) <= 0, signo * (b[eje] - lim) <= 0
                if ia:
                    r.append(a)
                if ia != ib:
                    t = (lim - a[eje]) / (b[eje] - a[eje])
                    r.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            q = r
        self.piso.append(forma([(a, b, base) for a, b in q], '#B4CEE8', extra=' opacity=".6"'))

    def ordena(self):
        e = 1e-6
        def papel(b):
            x0, y0, z0, x1, y1, z1 = b
            return (x0 - y1) * C30, (x1 - y0) * C30, (x0 + y0) / 2 - z1, (x1 + y1) / 2 - z0
        N = len(self.cosas)
        antes = [set() for _ in range(N)]
        for i in range(N):
            for j in range(N):
                if i == j:
                    continue
                a, b = self.cosas[i][0], self.cosas[j][0]
                p, q = papel(a), papel(b)
                if p[1] <= q[0] or q[1] <= p[0] or p[3] <= q[2] or q[3] <= p[2]:
                    continue
                # a queda detrás de b
                if a[3] <= b[0] + e or a[4] <= b[1] + e or a[5] <= b[2] + e:
                    if not (b[3] <= a[0] + e or b[4] <= a[1] + e or b[5] <= a[2] + e):
                        antes[j].add(i)
        hecho, orden = set(), []
        pend = sorted(range(N), key=lambda i: sum(self.cosas[i][0][:2]) + sum(self.cosas[i][0][3:5]))
        while pend:
            for i in pend:
                if antes[i] <= hecho:
                    break
            else:
                raise SystemExit('hay un ciclo entre objetos: revisar las cajas')
            pend.remove(i); hecho.add(i); orden.append(i)
        return [self.cosas[i] for i in orden]

    def svg(self, vista, archivo, titulo=''):
        vx, vy, vw, vh = vista
        def dentro(b):
            x0, y0, z0, x1, y1, z1 = b
            return not ((x1 - y0) * C30 * S < vx or (x0 - y1) * C30 * S > vx + vw
                        or (x1 + y1) / 2 * S - z0 * S < vy or ((x0 + y0) / 2 - z1) * S > vy + vh)
        t = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{n(vx)} {n(vy)} {n(vw)} {n(vh)}" width="{n(vw)}" height="{n(vh)}" stroke-linejoin="round" stroke-linecap="round">'
             + '<style>@media (prefers-reduced-motion:no-preference){.va{animation:va 1.2s linear 4}}@keyframes va{to{stroke-dashoffset:-22}}</style>'
             + ''.join(self.piso) + ''.join(d for b, d in self.ordena() if dentro(b)) + ''.join(self.encima) + '</svg>')
        open(os.path.join(SALIDA, archivo), 'w').write(t)
        print(archivo, len(t), 'bytes')
        return t


# ── Las piezas ────────────────────────────────────────────────

MUROS = {   # techo, cara izquierda, cara derecha, ventana, antepecho
    'blanco': ('#EEF5FC', '#FFFFFF', '#DCE8F5', '#A9CBEC', '#FFFFFF'),
    'celeste': ('#CFE2F6', '#C3DCF5', '#A3C6EA', '#F2F8FE', '#D9E9F9'),
    'azul': ('#4F92DB', '#3F86D6', '#2C6EBC', '#CFE4FA', '#6AA5E4'),
    'ladrillo': ('#E9D3C6', '#E2B49D', '#CC967C', '#FBEFE8', '#EBC6B3'),
}
PISO = 2.9


def ventanas(cara, fijo, u0, u1, pisos, color, z_base=PISO, ancho=1.15, alto=1.35, paso=2.3):
    cant = max(1, int((u1 - u0 - .6) // paso))
    hueco = (u1 - u0 - cant * ancho) / (cant + 1)
    d = ''
    for p in range(pisos):
        for i in range(cant):
            a = u0 + hueco + i * (ancho + hueco)
            z = z_base + p * PISO + .75
            d += camino(cara_y(a, a + ancho, fijo, z, z + alto) if cara == 'y' else cara_x(fijo, a, a + ancho, z, z + alto))
    return f'<path d="{d}" fill="{color}"/>' if d else ''


def tanque(x, y, z, r=.8, h=1.5):
    """El tanque de agua de cada techo."""
    cx, cy = P(x, y, z)
    a, b = r * 1.22 * S, r * .71 * S
    t = h * S
    return (f'<path d="M{n(cx-a)} {n(cy-t)}V{n(cy)}A{n(a)} {n(b)} 0 0 0 {n(cx+a)} {n(cy)}V{n(cy-t)}Z" fill="#5E86AE" stroke="{LEJOS}"/>'
            f'<ellipse cx="{n(cx)}" cy="{n(cy-t)}" rx="{n(a)}" ry="{n(b)}" fill="#86A9CB" stroke="{LEJOS}"/>')


def fierros(x, y, z):
    """Las columnas que esperan el piso que sigue."""
    d = ''.join(camino([(x + i, y + j, z), (x + i, y + j, z + 1.3)], False) for i in (0, .3) for j in (0, .3))
    return caja(x - .15, y - .15, z, .6, .6, .5, '#E4EDF6', '#D5E2EF', '#BFD2E5', LEJOS, .8) + f'<path d="{d}" stroke="#8C6B5A" stroke-width=".9" fill="none"/>'


def edificio(e, x, y, w, d, pisos, muro, toldo=None, tanques=(), columnas=(), puertas=True):
    ar, iz, de, ve, pre = MUROS[muro]
    h = pisos * PISO + .4
    x1, y1 = x + w, y + d
    g = forma(cara_y(x, x1, y1, 0, h), iz, LEJOS) + forma(cara_x(x1, y, y1, 0, h), de, LEJOS)
    g += ventanas('y', y1, x, x1, pisos - 1, ve) + ventanas('x', x1, y, y1, pisos - 1, ve)
    # losas entre pisos
    g += f'<path d="{"".join(camino([(x, y1, k * PISO), (x1, y1, k * PISO), (x1, y, k * PISO)], False) for k in range(1, pisos))}" fill="none" stroke="{LEJOS}" stroke-opacity=".45" stroke-width=".8"/>'
    if puertas:
        m = x + w / 2
        g += forma(camino(cara_y(x + .7, m - .35, y1, 0, 2.1)) + camino(cara_y(m + .35, x1 - .7, y1, 0, 2.1)), '#5F88B2' if muro != 'azul' else '#DCEBFA')
        g += forma(cara_x(x1, y + 1, y1 - 1, 0, 2.1), '#4E769F' if muro != 'azul' else '#BCD6F1')
    # azotea con su antepecho
    g += forma(tapa(x, x1, y, y1, h), pre, LEJOS) + forma(tapa(x + .4, x1 - .4, y + .4, y1 - .4, h), ar, LEJOS, .7)
    for a, b in columnas:
        g += fierros(x + a, y + b, h)
    for a, b in tanques:
        g += tanque(x + a, y + b, h)
    if toldo:
        c1, c2 = toldo
        k = max(3, int(w // 1.1)); p = (w - .6) / k
        for i in range(k):
            a = x + .3 + i * p
            g += forma([(a, y1, 2.8), (a + p, y1, 2.8), (a + p, y1 + 1.3, 2.15), (a, y1 + 1.3, 2.15)], c1 if i % 2 else c2)
        g += forma([(x + .3, y1, 2.8), (x1 - .3, y1, 2.8), (x1 - .3, y1 + 1.3, 2.15), (x + .3, y1 + 1.3, 2.15)], 'none', LEJOS, .9)
    e.sombra(x, y, x1, y1, min(h, 9))
    e.pon(x, y, x1, y1 + (1.3 if toldo else 0), h + 2, g)


def arbol(e, x, y, t=1.0):
    cx, cy = P(x, y, 0)
    r = 1.25 * t * S; h = 2.9 * t * S
    e.piso.append(f'<ellipse cx="{n(cx+9*t)}" cy="{n(cy)}" rx="{n(13*t)}" ry="{n(5.5*t)}" fill="#B4CEE8" opacity=".6"/>')
    g = (f'<path d="M{n(cx)} {n(cy)}V{n(cy-h)}" stroke="#5F7F9F" stroke-width="{n(2.2*t)}"/>'
         f'<ellipse cx="{n(cx)}" cy="{n(cy-h)}" rx="{n(r)}" ry="{n(r*1.35)}" fill="#8FC0EE" stroke="{LEJOS}"/>'
         f'<path d="M{n(cx+r*.15)} {n(cy-h-r*1.33)}A{n(r)} {n(r*1.35)} 0 0 1 {n(cx)} {n(cy-h+r*1.35)}A{n(r*1.5)} {n(r*1.6)} 0 0 0 {n(cx+r*.15)} {n(cy-h-r*1.33)}Z" fill="#6BA6DF"/>')
    e.pon(x - .6, y - .6, x + .6, y + .6, 4.7 * t, g)


def persona(e, x, y, ropa=AZUL, z=0):
    cx, cy = P(x, y, z)
    g = (f'<ellipse cx="{n(cx+3)}" cy="{n(cy)}" rx="5" ry="2.2" fill="#9DBBDA" opacity=".6"/>'
         f'<path d="M{n(cx-1.7)} {n(cy)}v-6M{n(cx+1.7)} {n(cy)}v-6" stroke="{TINTA}" stroke-width="2.3"/>'
         f'<path d="M{n(cx-3.4)} {n(cy-6)}v-5.6a3.4 3 0 0 1 6.8 0v5.6Z" fill="{ropa}"/>'
         f'<circle cx="{n(cx)}" cy="{n(cy-16.6)}" r="2.6" fill="#D9A184"/><path d="M{n(cx-2.7)} {n(cy-16.8)}a2.7 2.7 0 0 1 5.4 0Z" fill="{TINTA}"/>')
    e.pon(x - .3, y - .3, x + .3, y + .3, 2, g)


def puesto(e, x, y, c1, c2, w=3.4, d=2.6):
    """Un puesto de la feria."""
    g = f'<path d="{camino([(x,y,0),(x,y,2.4)],False)}{camino([(x+w,y,0),(x+w,y,2.4)],False)}" stroke="{LEJOS}" stroke-width="1.2"/>'
    g += caja(x + .2, y + .9, 0, w - .4, d - 1.2, .95, '#F6E3B4', '#EED08E', '#DDB76B', LEJOS, .8)
    for i in range(3):
        cx, cy = P(x + .8 + i * .95, y + 1.6, 1.05)
        g += f'<circle cx="{n(cx)}" cy="{n(cy)}" r="2.6" fill="{("#E27D5F", "#F5C542", "#7DBB8A")[i]}"/>'
    g += f'<path d="{camino([(x,y+d,0),(x,y+d,2.2)],False)}{camino([(x+w,y+d,0),(x+w,y+d,2.2)],False)}" stroke="{LEJOS}" stroke-width="1.2"/>'
    k = 5; p = (w + .4) / k
    for i in range(k):
        a = x - .2 + i * p
        g += forma([(a, y - .2, 2.9), (a + p, y - .2, 2.9), (a + p, y + d + .3, 2.2), (a, y + d + .3, 2.2)], c2 if i % 2 else c1)
        g += forma(cara_y(a, a + p, y + d + .3, 1.85, 2.2), c2 if i % 2 else c1)
    g += forma([(x - .2, y - .2, 2.9), (x + w + .2, y - .2, 2.9), (x + w + .2, y + d + .3, 2.2), (x + w + .2, y + d + .3, 1.85), (x - .2, y + d + .3, 1.85), (x - .2, y + d + .3, 2.2)], 'none', LEJOS, 1)
    e.sombra(x, y, x + w, y + d, 2.6)
    e.pon(x - .2, y - .2, x + w + .2, y + d + .3, 3, g)


def poste(e, x, y):
    cx, cy = P(x, y, 0)
    e.pon(x - .1, y - .1, x + .1, y + .1, 6.5, f'<path d="M{n(cx)} {n(cy)}V{n(cy-62)}q0-5 5-5h7" stroke="#6E90B3" stroke-width="1.8" fill="none"/><path d="M{n(cx+9)} {n(cy-67)}h8" stroke="{AMARILLO}" stroke-width="3.4"/>')


def combi(e, x0, y0, eje, propia=False, numero='18A', base=0):
    """La combi de la marca. `eje`: hacia dónde va. Se le ven el frente y un lado."""
    L, W = 8.6, 3.3
    def Q(a, b, z):
        return (x0 + a, y0 + b, z + base) if eje == 'x' else (x0 + b, y0 + a, z + base)
    lado, frente = ('y', 'x') if eje == 'x' else ('x', 'y')
    LADO, TECHO, FRENTE = ('#F3F8FD', '#FFFFFF', '#D3E2F1') if eje == 'x' else ('#CFDFEF', '#FFFFFF', '#EDF4FB')
    perfil = [(0, .55), (0, 3.2), (.12, 3.7), (.55, 3.95), (6.0, 3.95), (6.45, 3.8), (7.75, 2.35), (8.35, 2.1), (8.6, 1.75), (8.6, .55)]
    g = ''
    # techo y frente, por tiras
    for (a, z), (a2, z2) in zip(perfil[1:], perfil[2:]):
        na, nz = z - z2, a2 - a        # normal hacia afuera
        if na + nz <= 0:
            continue
        inc = nz / math.hypot(na, nz)
        color = TECHO if inc > .8 else ('#E6EFF8' if inc > .5 else FRENTE)
        g += forma([Q(a, 0, z), Q(a2, 0, z2), Q(a2, W, z2), Q(a, W, z)], color, TINTA, 1.1)
    # rayas del techo
    g += f'<path d="{"".join(camino([Q(1, b, 3.95), Q(5.6, b, 3.95)], False) for b in (.8, 1.65, 2.5))}" stroke="#C4D6E8" stroke-width="1" fill="none"/>'
    # parabrisas
    def pb(t, b):
        return Q(6.45 + 1.3 * t, b, 3.8 - 1.45 * t)
    g += forma([pb(.08, .28), pb(.93, .2), pb(.93, W - .2), pb(.08, W - .28)], VIDRIO, TINTA, 1)
    g += forma([pb(.16, W - .5), pb(.85, W - .5), pb(.85, W - 1.0), pb(.16, W - 1.35)] if eje == 'x' else [pb(.16, .5), pb(.85, .5), pb(.85, 1.0), pb(.16, 1.35)], '#4B7196')
    # la trompa: faros, parrilla, parachoques
    def tr(b0, b1, z0, z1):
        return [Q(L, b0, z0), Q(L, b1, z0), Q(L, b1, z1), Q(L, b0, z1)]
    g += forma(tr(0, W, .55, .95), VIDRIO, TINTA, 1)
    g += forma(tr(.95, W - .95, 1.12, 1.5), '#33526F')
    g += forma(tr(.18, .78, 1.12, 1.62), '#FFE9A8', TINTA, .9) + forma(tr(W - .78, W - .18, 1.12, 1.62), '#FFE9A8', TINTA, .9)
    # el costado
    g += forma([Q(a, W, z) for a, z in perfil], LADO, TINTA, 1.2)
    def co(pts, c, b=None, w=1):
        return forma([Q(a, W, z) for a, z in pts], c, b, w)
    g += co([(0, 1.72), (8.6, 1.72), (8.35, 2.1), (8.05, 2.22), (0, 2.22)], MARCA)
    g += co([(0, 1.5), (8.6, 1.5), (8.6, 1.72), (0, 1.72)], CIELO)
    g += co([(0, 1.4), (8.6, 1.4), (8.6, 1.5), (0, 1.5)], AMARILLO)
    g += co([(.45, 2.42), (5.05, 2.42), (5.05, 3.5), (.45, 3.5)], VIDRIO, TINTA, .9)
    g += co([(5.3, 2.42), (7.3, 2.42), (6.4, 3.45), (5.3, 3.5)], VIDRIO, TINTA, .9)
    g += f'<path d="{camino([Q(2.0, W, 2.42), Q(2.0, W, 3.5)], False)}{camino([Q(3.55, W, 2.42), Q(3.55, W, 3.5)], False)}" stroke="{LADO}" stroke-width="1.6"/>'
    g += co([(.7, 2.5), (1.2, 2.5), (1.65, 3.42), (1.15, 3.42)], '#4B7196') + co([(5.5, 2.5), (5.95, 2.5), (6.2, 3.35), (5.75, 3.4)], '#4B7196')
    g += f'<path d="{camino([Q(5.17, W, .75), Q(5.17, W, 3.6)], False)}{camino([Q(3.55, W, .75), Q(3.55, W, 2.42)], False) if eje == "x" else ""}" stroke="{TINTA}" stroke-opacity=".35" stroke-width=".9"/>'
    # ruedas
    for a in (1.75, 6.95):
        x, y, z = Q(a, W, .72)
        g += disco(lado, x, y, z + .06, .92, '#8AA6C1') + disco(lado, x, y, z, .74, TINTA) + disco(lado, x, y, z, .36, '#C9D9E8')
    # espejo
    x, y, z = Q(7.35, W + .35, 2.55)
    cx, cy = P(x, y, z)
    g += f'<path d="M{n(cx-2.4)} {n(cy-4)}h4.8v8h-4.8Z" fill="{TINTA}"/>'
    # el letrero de la ruta, sobre el techo
    ax, ay, az = Q(5.45, .55, 3.95)
    wx, wy = (.35, 2.2) if eje == 'x' else (2.2, .35)
    g += caja(ax, ay, az, wx, wy, 1.0, '#FFE08A', '#F5C542' if eje == 'y' else '#E0AE2C', '#F5C542' if eje == 'x' else '#E0AE2C', TINTA, 1)
    tx, ty, tz = Q(5.8, 1.65, 4.45)
    g += letrero(numero, frente, tx, ty, tz, .66, TINTA)
    fx, fy = (L, W) if eje == 'x' else (W, L)
    if propia:
        m = .75
        e.piso.append(forma([(x0 - m, y0 - m, base), (x0 + fx + m, y0 - m, base), (x0 + fx + m, y0 + fy + m, base), (x0 - m, y0 + fy + m, base)], CIELO, MARCA, 1.6, ' fill-opacity=".55" class="propia"'))
    e.sombra(x0 + .2, y0 + .2, x0 + fx - .1, y0 + fy - .1, 3.6, base=base)
    e.pon(x0, y0, x0 + fx, y0 + fy, 4.95, g)


def mototaxi(e, x0, y0, eje, color=AZUL, base=0):
    L, W = 4.0, 2.1
    def Q(a, b, z):
        return (x0 + a, y0 + b, z + base) if eje == 'x' else (x0 + b, y0 + a, z + base)
    lado = 'y' if eje == 'x' else 'x'
    claro, medio = ('#F3F8FD', '#D3E2F1') if eje == 'x' else ('#D3E2F1', '#F3F8FD')
    g = ''
    for (a, z), (a2, z2) in zip([(0, 2.5), (.3, 2.75), (2.3, 2.75), (3.1, 1.4), (3.3, .5)], [(.3, 2.75), (2.3, 2.75), (3.1, 1.4), (3.3, .5)]):
        g += forma([Q(a, 0, z), Q(a2, 0, z2), Q(a2, W, z2), Q(a, W, z)], color if a < 2 else ('#4B7196' if a < 3 else medio), TINTA, 1)
    g += forma([Q(a, W, z) for a, z in [(0, .45), (0, 2.5), (.3, 2.75), (2.3, 2.75), (3.1, 1.4), (3.3, .5), (3.3, .45)]], color, TINTA, 1)
    g += forma([Q(a, W, z) for a, z in [(.35, 1.3), (.35, 2.4), (2.15, 2.4), (2.7, 1.45), (2.7, 1.3)]], VIDRIO, TINTA, .8)
    x, y, z = Q(.8, W, .5); g += disco(lado, x, y, z, .52, TINTA) + disco(lado, x, y, z, .22, '#C9D9E8')
    x, y, z = Q(3.55, W / 2, .5); g += disco(lado, x, y, z, .5, TINTA) + disco(lado, x, y, z, .2, '#C9D9E8')
    fx, fy = (L, W) if eje == 'x' else (W, L)
    e.sombra(x0 + .2, y0 + .2, x0 + fx - .4, y0 + fy - .1, 2.4, base=base)
    e.pon(x0, y0, x0 + fx, y0 + fy, 2.8, g)


def acera(e, x0, y0, x1, y1, color='#F7FBFF', z=.35):
    e.piso.append(forma(cara_y(x0, x1, y1, -z, 0), '#BBD3EB') + forma(cara_x(x1, y0, y1, -z, 0), '#A5C3E1') + forma(tapa(x0, x1, y0, y1, 0), color, '#BBD3EB', .9))


def redonda(pts, r):
    """Una línea sobre el piso con las esquinas redondeadas."""
    q = [P(*p) for p in pts]
    d = f'M{n(q[0][0])} {n(q[0][1])}'
    for i in range(1, len(q) - 1):
        a, b, c = q[i - 1], q[i], q[i + 1]
        la, lc = math.dist(a, b), math.dist(b, c)
        k1, k2 = min(r * S / la, .5), min(r * S / lc, .5)
        d += f'L{n(b[0]+(a[0]-b[0])*k1)} {n(b[1]+(a[1]-b[1])*k1)}Q{n(b[0])} {n(b[1])} {n(b[0]+(c[0]-b[0])*k2)} {n(b[1]+(c[1]-b[1])*k2)}'
    return d + f'L{n(q[-1][0])} {n(q[-1][1])}'


def linea(d, color, ancho, extra=''):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{ancho}"{extra}/>'


# ── La ciudad de la portada ───────────────────────────────────

def ciudad():
    X, Y = 56, 48
    e = Escena(X)
    A0, A1 = 13.5, 22.5          # la calle que baja a la derecha (y)
    B0, B1 = 37, 46              # la que baja a la izquierda (x)
    z = .35
    # la maqueta: canto, pista
    e.piso.append(forma(cara_y(0, X, Y, -2, -z), '#A9C8E8') + forma(cara_x(X, 0, Y, -2, -z), '#8FB4DB') + forma(tapa(0, X, 0, Y, -z), '#C9DDF1'))
    # Todo lo que pisa la pista se dibuja en z=0; la acera solo le suma un canto
    ly, lx = (A0 + A1) / 2, (B0 + B1) / 2
    for d in (camino([(0, ly, -z), (B0 - 3, ly, -z)], False), camino([(lx, A1 + 3, -z), (lx, Y, -z)], False), camino([(B1 + 3, ly, -z), (X, ly, -z)], False), camino([(lx, 0, -z), (lx, A0 - 3, -z)], False)):
        e.piso.append(linea(d, '#FFFFFF', 2, ' stroke-dasharray="12 10"'))
    # pasos de peatones
    ceb = ''
    for i in range(6):
        k = A0 + .6 + i * 1.45
        ceb += camino(tapa(B0 - 2.6, B0 - .7, k, k + .75, -z))
        k = B0 + .6 + i * 1.45
        ceb += camino(tapa(k, k + .75, A1 + .7, A1 + 2.6, -z))
    e.piso.append(forma(ceb, '#F4F9FE'))
    acera(e, 0, 0, B0, A0); acera(e, B1, 0, X, A0)
    acera(e, 0, A1, B0, Y); acera(e, B1, A1, X, Y)

    # atrás: la fila de edificios
    edificio(e, .8, 1.5, 8.2, 9, 4, 'ladrillo', columnas=((.6, .6), (7, .6), (.6, 7.8), (7, 7.8)), toldo=(MARCA, '#FFFFFF'))
    edificio(e, 9.6, 1.5, 7.6, 9, 6, 'blanco', tanques=((2, 3),))
    edificio(e, 17.8, 1.5, 8.6, 9, 3, 'celeste', toldo=(AMARILLO, '#FFFFFF'), tanques=((6, 3), (3.4, 3)))
    edificio(e, 27, 1.5, 8.6, 9, 5, 'azul', tanques=((2.4, 2.6),))
    edificio(e, 47.6, 1.5, 7.4, 9, 4, 'blanco', columnas=((.6, .6), (6.2, .6), (.6, 7.8), (6.2, 7.8)))
    # a la derecha
    edificio(e, 48.4, 25, 6.6, 7.4, 2, 'celeste', tanques=((2, 2),))
    edificio(e, 48.4, 33, 6.6, 7, 2, 'ladrillo', columnas=((.6, .6), (5.4, .6), (.6, 5.8), (5.4, 5.8)))
    arbol(e, 51.5, 44, 1.05)

    # la plaza, con su feria
    e.piso.append(forma(tapa(5, 32, 28, 44.5, 0), '#E3EFFB', '#C9DDF1', 1))
    e.piso.append(forma(camino([(5, 36.2, 0), (32, 36.2, 0)], False) + camino([(18.5, 28, 0), (18.5, 44.5, 0)], False), 'none', '#F7FBFF', 9))
    for i, (x, y) in enumerate([(7, 30), (12.4, 30), (21.2, 30), (26.6, 30), (7, 39.2), (12.4, 39.2)]):
        puesto(e, x, y, (MARCA, AMARILLO, MARCA)[i % 3], '#FFFFFF')
    for x, y, t in [(2.4, 26.5, 1.05), (2.4, 34.5, 1.1), (2.4, 42, 1.05), (34.5, 28.6, 1.05), (34.5, 36.5, 1.1), (34.5, 44.5, 1.05), (10, 46.3, 1), (19, 46.3, 1), (28, 46.3, 1), (22.6, 41, 1.3), (28.6, 41, 1.3)]:
        arbol(e, x, y, t)
    for x, y, c in [(18.6, 34.3, AZUL), (20, 37.4, '#C9775A'), (11.2, 36.6, AMARILLO), (28, 36, AZUL), (15.6, 24.2, AZUL), (17, 24.3, '#C9775A'), (18.4, 24.2, AMARILLO), (30.6, 12.1, AZUL), (13, 12.2, '#C9775A'), (47.2, 30, AMARILLO), (25.8, 38, '#C9775A')]:
        persona(e, x, y, c)
    for x, y in [(12.6, 12.6), (36.2, 12.6), (47, 23.4)]:
        poste(e, x, y)

    # la ruta y las tres combis: 24,5 m de una a otra
    cy, cx = 20.35, 39.25                    # centro del carril de cada calle
    g1 = [(.8 + 8.6 + .9, cy, -z), (25.3 - 1.1, cy, -z)]
    e.piso.append(linea(redonda([(0, cy, -z), (cx, cy, -z), (cx, Y, -z)], 2.6), '#FFFFFF', 9))
    e.piso.append(linea(redonda([(0, cy, -z), (cx, cy, -z), (cx, Y, -z)], 2.6), MARCA, 4.2))
    tramo2 = [(25.3 + 8.6 + 1, cy, -z), (cx, cy, -z), (cx, 30.2 - .9, -z)]
    for d in (redonda(g1, 0), redonda(tramo2, 2.6)):
        e.piso.append(linea(d, VERDE, 7) + linea(d, '#FFFFFF', 2, ' stroke-dasharray="1 10" class="va"'))
    combi(e, .8, cy - 1.65, 'x', base=-z)
    combi(e, 25.3, cy - 1.65, 'x', propia=True, base=-z)
    combi(e, cx - 1.65, 30.2, 'y', base=-z)
    mototaxi(e, 38.2, 6.2, 'y', base=-z)
    # los letreros con los minutos van en la página, no en el dibujo
    return e, {'atras': P(17.2, cy, 0), 'adelante': P(cx, 24.6, 0), 'propia': P(29.6, cy, 4)}


def pin(cx, cy, k=1, color=AZUL):
    return (f'<ellipse cx="{n(cx)}" cy="{n(cy)}" rx="{n(7*k)}" ry="{n(3.4*k)}" fill="{TINTA}" opacity=".22"/>'
            f'<path transform="translate({n(cx)} {n(cy)}) scale({k})" d="M0 0C-5-9-13-15-13-24A13 13 0 0 1 13-24C13-15 5-9 0 0Z" fill="{color}" stroke="{TINTA}" stroke-width="1.6"/>'
            f'<circle cx="{n(cx)}" cy="{n(cy-24*k)}" r="{n(5*k)}" fill="#fff"/>')


def losa(e, x1, y1, h=.7, arriba='#F7FBFF', izq='#B9D3EE', der='#9DBFE2'):
    e.piso.append(forma(cara_y(0, x1, y1, -h, 0), izq, LEJOS, .9) + forma(cara_x(x1, 0, y1, -h, 0), der, LEJOS, .9) + forma(tapa(0, x1, 0, y1, 0), arriba, LEJOS, .9))


def paso_mapa():
    """Registramos su flota: el mapa con la ruta marcada."""
    e = Escena(18)
    losa(e, 18, 15)
    for x0, y0, x1, y1 in [(1, 1, 5.4, 4), (6.8, 1, 12, 4), (13.4, 1, 17, 4), (1, 5.4, 5.4, 9.6), (13.4, 5.4, 17, 9.6), (1, 11, 5.4, 14), (6.8, 11, 12, 14), (13.4, 11, 17, 14)]:
        e.piso.append(forma(tapa(x0, x1, y0, y1, 0), '#DCEAF8'))
    e.piso.append(forma(tapa(6.8, 12, 5.4, 9.6, 0), '#BFDDF8'))
    d = redonda([(1.6, 10.3, 0), (6.1, 10.3, 0), (6.1, 4.7, 0), (12.7, 4.7, 0), (12.7, 12.5, 0)], 1)
    e.piso.append(linea(d, '#FFFFFF', 8) + linea(d, MARCA, 4.4))
    for (x, y), c in zip([(1.6, 10.3), (6.1, 6.2), (12.7, 12.5)], (AZUL, AMARILLO, AZUL)):
        cx, cy = P(x, y, 0)
        e.encima.append(pin(cx, cy, 1.15, c))
    return e


def paso_accesos():
    """Repartimos los accesos: el celular y las credenciales."""
    e = Escena(18)
    losa(e, 18, 11)
    x, y, w, d, h = 2, 4, 5.4, .8, 9.6
    e.sombra(x, y, x + w, y + d, 8)
    g = caja(x, y, 0, w, d, h, '#2A4864', TINTA, '#1A3652', TINTA, 1.2)
    f = y + d
    g += forma(cara_y(x + .3, x + w - .3, f, .35, h - .35), '#F7FBFF')
    g += forma(cara_y(x + .3, x + w - .3, f, h - .75, h - .35), VERDE)
    g += letrero('5:49', 'y', x + w / 2, f, 6.5, 1.35, VERDE)
    g += forma(cara_y(x + .8, x + w - .8, f, 4.95, 5.05), '#C9DDF1')
    g += letrero('5:57', 'y', x + w / 2, f, 4.0, .9, VERDE)
    g += forma(cara_y(x + .8, x + w - .8, f, 2.0, 2.9), '#FFFFFF', '#B78A1F', 1)
    g += forma(cara_y(x + .8, x + w - .8, f, .75, 1.6), '#DCEAF8')
    e.pon(x, y, x + w, y + d, h, g)
    for x, c in ((9.6, AZUL), (13.6, '#C9775A')):
        g = caja(x, 5.6, 0, 3.4, .35, 4.9, '#FFFFFF', '#FFFFFF', '#C3D9EF', TINTA, 1.1)
        f = 5.95
        g += forma(cara_y(x, x + 3.4, f, 4.1, 4.9), MARCA, TINTA, 1.1)
        cx, cy = P(x + 1.7, f, 2.35)
        m = matriz('y', x + 1.7, f, 2.35)
        g += (f'<g transform="matrix({" ".join(n(v) for v in m)})"><path d="M-.95-.75V-.35A.95.75 0 0 0 .95-.35V-.75Z" fill="{c}"/><circle cy=".85" r=".55" fill="#D9A184"/></g>')
        g += forma(cara_y(x + .6, x + 2.8, f, .75, 1.0), '#A9CBEC')
        e.sombra(x, 5.6, x + 3.4, 5.95, 4)
        e.pon(x, 5.6, x + 3.4, 5.95, 4.9, g)
    return e


def paso_ruta():
    """Salen a ruta: la combi deja el paradero."""
    e = Escena(18)
    losa(e, 18, 11, arriba='#C9DDF1')
    e.piso.append(forma(tapa(0, 18, 0, 4.2, 0), '#F7FBFF', '#BBD3EB', .9))
    e.piso.append(linea(camino([(0, 10.2, 0), (18, 10.2, 0)], False), '#FFFFFF', 2.2, ' stroke-dasharray="12 10"'))
    d = camino([(12.4, 7.1, 0), (18, 7.1, 0)], False)
    e.piso.append(linea(d, '#FFFFFF', 9) + linea(d, MARCA, 4.6))
    # el paradero
    g = f'<path d="{camino([(2, 1, 0), (2, 1, 4.6)], False)}{camino([(8.4, 1, 0), (8.4, 1, 4.6)], False)}" stroke="{TINTA}" stroke-width="2"/>'
    g += forma(cara_y(2, 8.4, 1, 1.2, 4.2), '#CFE4FA', LEJOS, 1, ' fill-opacity=".85"')
    g += caja(2.6, 1.3, .9, 5.2, .9, .3, '#8FC0EE', '#5E9BDB', '#3F86D6', LEJOS)
    g += caja(1.5, .4, 4.6, 7.4, 2.6, .35, '#4F92DB', MARCA, '#1C62B4', TINTA, 1)
    e.sombra(1.5, .8, 8.9, 3, 3)
    e.pon(1.5, .4, 8.9, 3, 5, g)
    persona(e, 10.2, 2.3, AMARILLO); persona(e, 11.6, 2.7, AZUL)
    arbol(e, 15.6, 2, 1.05)
    combi(e, 3, 5.5, 'x')
    return e


def cierre():
    """Tres combis en fila, a la misma distancia."""
    e = Escena()
    L = 46
    e.piso.append(forma(tapa(0, L, 0, 9, 0), '#BBD6F2'))
    e.piso.append(linea(camino([(0, .8, 0), (L, .8, 0)], False) + camino([(0, 8.2, 0), (L, 8.2, 0)], False), '#FFFFFF', 1.6))
    d = camino([(0, 4.5, 0), (L, 4.5, 0)], False)
    e.piso.append(linea(d, '#FFFFFF', 8) + linea(d, VERDE, 5.4))
    for i, x in enumerate((2.5, 18.7, 34.9)):
        combi(e, x, 2.85, 'x', propia=i == 1)
    return e


# ── La vía vista desde arriba ─────────────────────────────────

def combi_arriba():
    """Plana, mirando hacia arriba, centrada; mide 84 x 200."""
    return (f'<path d="M-46-52h-9a3 3 0 0 0-3 3v11h12ZM46-52h9a3 3 0 0 1 3 3v11h-12Z" fill="{TINTA}"/>'
            f'<rect x="-42" y="-100" width="84" height="200" rx="17" fill="#F3F8FD" stroke="{TINTA}" stroke-width="3"/>'
            f'<path d="M-42-20h8V96a17 17 0 0 1-8-13ZM42-20h-8V96a17 17 0 0 0 8-13Z" fill="{MARCA}"/>'
            f'<path d="M-37-82q3-14 14-14h46q11 0 14 14l-4 10h-66Z" fill="#DCE8F5"/>'
            f'<rect x="-36" y="-93" width="13" height="8" rx="3" fill="#FFE9A8" stroke="{TINTA}" stroke-width="1.6"/><rect x="23" y="-93" width="13" height="8" rx="3" fill="#FFE9A8" stroke="{TINTA}" stroke-width="1.6"/>'
            f'<path d="M-36-60q36-14 72 0l-6 25q-30-9-60 0Z" fill="{VIDRIO}" stroke="{TINTA}" stroke-width="2"/><path d="M-27-58l12-3-3 21-7 2Z" fill="#4B7196"/>'
            f'<rect x="-22" y="-24" width="44" height="21" rx="4" fill="{AMARILLO}" stroke="{TINTA}" stroke-width="2.4"/>'
            f'<path d="M-24 8h48v76h-48Z" fill="none" stroke="#C4D6E8" stroke-width="2.4"/><path d="M-24 27h48M-24 46h48M-24 65h48" stroke="#C4D6E8" stroke-width="2.4"/>')


def via():
    """La ruta en perspectiva: la combi de adelante, la propia y la de atrás."""
    W, H = 260, 1000
    def x(y, u):                        # u de -1 a 1; angosta arriba
        return W / 2 + u * (16 + (W / 2 - 20) * (y / H))
    d = f'M{n(x(0,-1))} 0L{n(x(0,1))} 0L{n(x(H,1))} {H}L{n(x(H,-1))} {H}Z'
    t = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">'
         f'<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F6FAFE"/><stop offset=".35" stop-color="#A9D3F9"/><stop offset="1" stop-color="{MARCA}"/></linearGradient></defs>'
         f'<path d="{d}" fill="url(#g)"/>')
    y = 24
    while y < H:
        k = .3 + .7 * y / H
        t += f'<path d="M{W/2} {n(y)}v{n(26*k)}" stroke="#fff" stroke-width="{n(7*k)}" stroke-opacity="{n(.35+.65*y/H)}"/>'
        y += 62 * k
    for y, k in ((270, .5), (640, .8)):
        t += f'<g transform="translate({W/2} {y}) scale({k})"><path d="M-36-80h96v196h-96Z" fill="{TINTA}" opacity=".16"/>{combi_arriba()}</g>'
    glifo = LETRA.getGlyphSet(); cm = LETRA.getBestCmap()
    for y, k in ((270, .5), (640, .8)):
        pl = SVGPathPen(glifo, ntos=lambda v: n(v)); q = 17 * k / 700; cur = -sum(glifo[cm[ord(c)]].width for c in '18A') * q / 2
        for c in '18A':
            glifo[cm[ord(c)]].draw(TransformPen(pl, (q, 0, 0, -q, W / 2 + cur, y - 13.5 * k + 6.1 * k))); cur += glifo[cm[ord(c)]].width * q
        t += f'<path d="{pl.getCommands()}" fill="{TINTA}"/>'
    t += '</svg>'
    open(os.path.join(SALIDA, 'via.svg'), 'w').write(t)
    print('via.svg', len(t), 'bytes')


def marco(X, Y, alto):
    """Las tres tarjetas llevan el mismo marco, con la losa centrada."""
    w, h = 306, 262
    centro = (P(0, Y)[0] + P(X, 0)[0]) / 2
    return centro - w / 2, (P(X, Y)[1] + 8 - alto - h) / 2, w, h


if __name__ == '__main__':
    e, m = ciudad()
    x0, x1 = P(0, 48)[0], P(56, 0)[0]
    entera = (x0 - 6, -130, x1 - x0 + 12, P(56, 48)[1] + 130 + 26)
    cerca = (-194, 20, 400, 392)
    for vista, archivo in ((entera, 'ciudad.svg'), (cerca, 'ciudad-celular.svg')):
        e.svg(vista, archivo)
        for k, (x, y) in m.items():
            print('   ', k, round((x - vista[0]) / vista[2] * 100, 1), round((y - vista[1]) / vista[3] * 100, 1))
    paso_mapa().svg(marco(18, 15, 40), 'paso-mapa.svg')
    paso_accesos().svg(marco(18, 11, 76), 'paso-accesos.svg')
    paso_ruta().svg(marco(18, 11, 56), 'paso-ruta.svg')
    cierre().svg((P(0, 9)[0], -50, P(46, 0)[0] - P(0, 9)[0], P(46, 9)[1] + 50), 'fila.svg')
    via()
