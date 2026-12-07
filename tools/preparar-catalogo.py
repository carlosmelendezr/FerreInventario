#!/usr/bin/env python3
"""Prepara el export de Odoo para publicarlo como catálogo de la app.

Uso:
    python tools/preparar-catalogo.py "C:\\ruta\\Producto (product.template).csv"
    python tools/preparar-catalogo.py export.csv --out data/catalogo.csv
    python tools/preparar-catalogo.py export.csv --dry-run

Qué hace:
  - Detecta el separador (coma, punto y coma o tabulador) y el BOM.
  - Toma solo las columnas que la app entiende, por nombre (el orden da igual):
    referencia, nombre, unidad de medida, código de barras, cantidad a la mano.
  - Descarta columnas de Odoo que no sirven para el conteo, como
    "Categoría del producto/# Productos", que exporta un id en vez del nombre.
  - Reescribe el archivo con ';', UTF-8 con BOM y comillas solo donde hacen falta,
    para que Excel en español lo abra bien y la app lo lea igual.
  - Compara con el catálogo publicado y resume qué cambió.
"""

import argparse
import csv
import io
import pathlib
import sys
import unicodedata

CAMPOS = [
    # (clave interna, encabezados aceptados)
    ("code", ["referencia interna", "referencia", "default code", "codigo", "sku", "ref"]),
    ("name", ["nombre", "name", "producto", "descripcion"]),
    ("uom", ["unidad de medida", "udm", "unidad", "uom"]),
    ("category", ["categoria del producto", "categoria", "categ", "category", "familia"]),
    ("barcode", ["codigo de barras", "barcode", "ean", "ean13", "upc"]),
    ("qty", ["cantidad a la mano", "cantidad a mano", "cantidad disponible", "cantidad", "stock", "existencia"]),
]

SALIDA_POR_DEFECTO = pathlib.Path(__file__).resolve().parent.parent / "data" / "catalogo.csv"


def normalizar(texto):
    sin_acentos = "".join(
        c for c in unicodedata.normalize("NFD", str(texto or "")) if unicodedata.category(c) != "Mn"
    )
    limpio = "".join(c if c.isalnum() else " " for c in sin_acentos.lower())
    return " ".join(limpio.split())


def detectar_delimitador(linea):
    mejor, mejor_conteo = ",", 0
    for cand in [";", "\t", ",", "|"]:
        conteo = linea.count(cand)
        if conteo > mejor_conteo:
            mejor, mejor_conteo = cand, conteo
    return mejor


def leer(origen):
    crudo = origen.read_bytes()
    texto = crudo.decode("utf-8-sig")
    primera = next((l for l in texto.splitlines() if l.strip()), "")
    separador = detectar_delimitador(primera)
    filas = list(csv.reader(io.StringIO(texto), delimiter=separador))
    filas = [f for f in filas if any(c.strip() for c in f)]
    if not filas:
        raise SystemExit("El archivo está vacío.")

    cabecera = [normalizar(c) for c in filas[0]]
    indices = {}
    for clave, alias in CAMPOS:
        for i, col in enumerate(cabecera):
            if col in alias and clave not in indices:
                indices[clave] = i
                break

    if "name" not in indices and "code" not in indices:
        raise SystemExit(
            "No se reconoce la cabecera. Se esperaba al menos Nombre o Referencia interna.\n"
            f"Cabecera leída: {filas[0]}"
        )

    faltantes = [c for c in ("code", "name", "qty") if c not in indices]
    if faltantes:
        print(f"  aviso: no se encontraron las columnas {faltantes}", file=sys.stderr)

    registros = []
    for fila in filas[1:]:
        def valor(clave):
            i = indices.get(clave)
            return fila[i].strip() if i is not None and i < len(fila) else ""

        nombre = valor("name")
        ref = valor("code")
        if not nombre and not ref:
            continue
        cantidad = valor("qty")
        try:
            numero = float(cantidad)
            cantidad = str(int(numero)) if numero == int(numero) else str(numero)
        except ValueError:
            cantidad = "0"
        registros.append({
            "code": ref,
            "name": nombre or ref,
            "uom": valor("uom"),
            "category": valor("category"),
            "barcode": valor("barcode"),
            "qty": cantidad,
        })
    return registros, separador, bool(crudo[:3] == b"\xef\xbb\xbf")


def escribir(destino, registros):
    columnas = ["Referencia interna", "Nombre", "Unidad de medida"]
    incluir_categoria = any(r.get("category") for r in registros)
    incluir_barcode = any(r["barcode"] for r in registros)
    if incluir_categoria:
        columnas.append("Categoría del producto")
    if incluir_barcode:
        columnas.append("Código de barras")
    columnas.append("Cantidad a la mano")

    buffer = io.StringIO()
    escritor = csv.writer(buffer, delimiter=";", quoting=csv.QUOTE_MINIMAL, lineterminator="\r\n")
    escritor.writerow(columnas)
    for r in registros:
        fila = [r["code"], r["name"], r["uom"]]
        if incluir_categoria:
            fila.append(r.get("category", ""))
        if incluir_barcode:
            fila.append(r["barcode"])
        fila.append(r["qty"])
        escritor.writerow(fila)

    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_bytes(b"\xef\xbb\xbf" + buffer.getvalue().encode("utf-8"))


def leer_publicado(ruta):
    if not ruta.exists():
        return {}
    registros, _, _ = leer(ruta)
    return {r["code"] or ("n:" + r["name"]): r for r in registros}


def main():
    parser = argparse.ArgumentParser(description="Prepara un export de Odoo para la app.")
    parser.add_argument("origen", help="CSV exportado de Odoo")
    parser.add_argument("--out", default=str(SALIDA_POR_DEFECTO), help="destino (por defecto data/catalogo.csv)")
    parser.add_argument("--dry-run", action="store_true", help="solo muestra el resumen, no escribe")
    parser.add_argument(
        "--cero",
        action="store_true",
        help="pone todas las cantidades en 0 (inventario inicial: todo lo contado será diferencia)",
    )
    args = parser.parse_args()

    origen = pathlib.Path(args.origen)
    destino = pathlib.Path(args.out)
    if not origen.exists():
        raise SystemExit(f"No existe: {origen}")

    registros, separador, con_bom = leer(origen)
    antes = leer_publicado(destino)

    if args.cero:
        con_stock = sum(1 for r in registros if float(r["qty"]) != 0)
        suma_previa = sum(float(r["qty"]) for r in registros)
        for r in registros:
            r["qty"] = "0"
        antes = {}  # el diff contra el publicado no aporta cuando se pone todo a cero
        print(f"inventario a cero: {len(registros)} productos · {con_stock} tenían stock · {suma_previa:g} unidades anuladas")

    print(f"origen: {origen.name}")
    print(f"  separador detectado: {separador!r} · BOM: {'sí' if con_bom else 'no'} · filas: {len(registros)}")
    print(f"  con código de barras: {sum(1 for r in registros if r['barcode'])}")
    if any(r.get("category") for r in registros):
        print(f"  categorías distintas: {len({r['category'] for r in registros if r['category']})}")
    print(f"  sin referencia: {sum(1 for r in registros if not r['code'])}")
    print(f"  suma de cantidades: {sum(float(r['qty']) for r in registros):g}")
    print(f"  en cero: {sum(1 for r in registros if float(r['qty']) == 0)}")

    if antes:
        claves_nuevas = [r for r in registros if (r["code"] or "n:" + r["name"]) not in antes]
        claves_viejas = [c for c in antes if c not in {(r["code"] or "n:" + r["name"]) for r in registros}]
        cambios = [
            (r["name"], antes[r["code"] or "n:" + r["name"]]["qty"], r["qty"])
            for r in registros
            if (r["code"] or "n:" + r["name"]) in antes
            and antes[r["code"] or "n:" + r["name"]]["qty"] != r["qty"]
        ]
        print("\ncomparado con el catálogo publicado:")
        print(f"  antes: {len(antes)} · ahora: {len(registros)}")
        print(f"  nuevos: {len(claves_nuevas)} · eliminados: {len(claves_viejas)} · cantidades cambiadas: {len(cambios)}")
        for nombre, viejo, nuevo in cambios[:8]:
            print(f"    {nombre[:52]:52} {viejo:>9} -> {nuevo}")
        if len(cambios) > 8:
            print(f"    … y {len(cambios) - 8} más")

    if args.dry_run:
        print("\n(dry-run: no se escribió nada)")
        return

    escribir(destino, registros)
    print(f"\nescrito: {destino} ({destino.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
