import Parser from "rss-parser";
import { createHash } from "node:crypto";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

// ========================================
// CONFIGURACIÓN
// ========================================

const FEEDS = [
  {
    nombre: "Google News - Alhendín",
    url: "https://news.google.com/rss/search?q=Alhendin+when:7d&hl=es&gl=ES&ceid=ES:es",
    categoria: "Prensa"
  }

  // Aquí añadiremos más fuentes RSS.
];

// Por seguridad, inicialmente no publicamos.
const PUBLICAR = process.env.WRITE_NEWS === "1";

const parser = new Parser({
  timeout: 20000,
  headers: {
    "User-Agent": "AlhendinAlDia/1.0"
  }
});

// ========================================
// NORMALIZAR TEXTO
// ========================================

function normalizar(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// ========================================
// COMPROBAR NOTICIAS DE ALHENDÍN
// ========================================

function esNoticiaAlhendin(noticia) {

  const texto = normalizar(
    (noticia.title || "") + " " +
    (noticia.contentSnippet || "")
  );

  return texto.includes("alhendin");
}

// ========================================
// OBTENER FUENTE
// ========================================

function obtenerFuente(noticia, fuente) {

  const titulo = noticia.title || "";

  const partes = titulo.split(" - ");

  if (partes.length > 1) {
    return partes[partes.length - 1].trim();
  }

  return fuente.nombre;
}

// ========================================
// LIMPIAR TITULAR
// ========================================

function limpiarTitulo(titulo) {

  const partes = String(titulo || "").split(" - ");

  if (partes.length > 1) {
    partes.pop();
    return partes.join(" - ").trim();
  }

  return String(titulo || "").trim();
}

// ========================================
// GENERAR IDENTIFICADOR
// ========================================

function generarId(titulo) {

  return createHash("sha256")
    .update(normalizar(titulo))
    .digest("hex")
    .slice(0, 32);
}

// ========================================
// CONECTAR FIREBASE
// ========================================

function conectarFirebase() {

  const secreto = process.env.FIREBASE_SERVICE_ACCOUNT;

  if (!secreto) {
    throw new Error(
      "Falta FIREBASE_SERVICE_ACCOUNT. No se puede publicar."
    );
  }

  const credenciales = JSON.parse(secreto);

  if (credenciales.project_id !== "alhendinnews") {
    throw new Error(
      "La credencial no pertenece al proyecto esperado."
    );
  }

  const app = initializeApp({
    credential: cert(credenciales)
  });

  return getFirestore(app);
}

// ========================================
// BUSCAR NOTICIAS
// ========================================

async function buscarNoticias() {

  console.log("================================");
  console.log("ALHENDÍN AL DÍA");
  console.log("Buscador automático de noticias");
  console.log("================================");

  console.log(
    PUBLICAR
      ? "MODO: PUBLICACIÓN ACTIVADA"
      : "MODO: PRUEBA SIN PUBLICAR"
  );

  let db = null;

  if (PUBLICAR) {
    db = conectarFirebase();
    console.log("Firebase preparado.");
  }

  let encontradas = 0;
  let nuevas = 0;
  let duplicadas = 0;
  let errores = 0;

  const idsProcesados = new Set();

  for (const fuente of FEEDS) {

    console.log("\nConsultando:", fuente.nombre);

    try {

      const feed = await parser.parseURL(fuente.url);

      console.log(
        "Resultados RSS:",
        feed.items.length
      );

      for (const noticia of feed.items) {

        if (!esNoticiaAlhendin(noticia)) {
          continue;
        }

        const titulo = limpiarTitulo(noticia.title);

        if (!titulo || !noticia.link) {
          continue;
        }

        const id = generarId(titulo);

        if (idsProcesados.has(id)) {
          duplicadas++;
          continue;
        }

        idsProcesados.add(id);
        encontradas++;

        // RESUMEN

        const resumen = (
          noticia.contentSnippet || titulo
        ).trim().slice(0, 500);

        // FECHA DE PUBLICACIÓN

        const fechaOriginal =
          noticia.isoDate || noticia.pubDate;

        const fecha =
          fechaOriginal &&
          !Number.isNaN(
            new Date(fechaOriginal).getTime()
          )
            ? new Date(fechaOriginal).toISOString()
            : new Date().toISOString();

        // DATOS PARA FIRESTORE

        const datos = {
          title: titulo,
          normalizedTitle: normalizar(titulo),
          summary: resumen,
          content: resumen,
          source: obtenerFuente(noticia, fuente),
          sourceUrl: noticia.link,
          category: fuente.categoria,
          image: "",
          publishedAt: fecha,
          visits: 0
        };

        console.log("\n----------------------------");
        console.log("Noticia:", titulo);
        console.log("Fuente:", datos.source);
        console.log("Fecha:", datos.publishedAt);

        // MODO DE PRUEBA

        if (!PUBLICAR) {

          console.log(
            "Estado: preparada para publicar"
          );

          nuevas++;
          continue;
        }

        // PUBLICACIÓN EN FIRESTORE

        const referencia = db
          .collection("news")
          .doc(id);

        try {

          await referencia.create({
            ...datos,
            createdAt: FieldValue.serverTimestamp()
          });

          console.log(
            "Estado: publicada en Firebase"
          );

          nuevas++;

        } catch (error) {

          if (
            error.code === 6 ||
            error.code === "already-exists"
          ) {

            console.log(
              "Estado: noticia duplicada"
            );

            duplicadas++;

          } else {

            errores++;

            console.error(
              "Error al guardar noticia:",
              error.message
            );

          }

        }

      }

    } catch (error) {

      errores++;

      console.error(
        "Error consultando RSS:",
        error.message
      );

    }

  }

  // ========================================
  // RESUMEN FINAL
  // ========================================

  console.log("\n================================");
  console.log("RESUMEN");
  console.log("================================");

  console.log(
    "Noticias encontradas:",
    encontradas
  );

  console.log(
    PUBLICAR
      ? "Noticias publicadas:"
      : "Noticias preparadas:",
    nuevas
  );

  console.log(
    "Duplicadas:",
    duplicadas
  );

  console.log(
    "Errores:",
    errores
  );

  if (errores > 0) {
    process.exitCode = 1;
  }

}

// ========================================
// INICIAR PROGRAMA
// ========================================

buscarNoticias().catch(error => {

  console.error(
    "Error general:",
    error.message
  );

  process.exitCode = 1;

});