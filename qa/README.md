# QA de Mollet

Pruebas de la API desde afuera, como lo haría un cliente real. Complementan las pruebas
unitarias y de integración (JUnit, Mockito y Testcontainers) que corren con `./mvnw verify`.

| Carpeta | Herramienta | Qué prueba |
|---|---|---|
| `postman/` | Postman + Newman | 29 peticiones y 62 validaciones funcionales |
| `k6/` | k6 | Estrés: 50 usuarios transfiriendo a la vez |

## 1. Pruebas funcionales (Postman)

La colección `postman/mollet.postman_collection.json` se puede abrir en Postman
(*Import*) o correr por consola con Newman. Cada corrida crea usuarios nuevos, así que se
puede repetir sin limpiar la base.

| Grupo | Casos |
|---|---|
| 0. Salud | La API responde `UP` |
| 1. Autenticación | Registro, correo repetido (409), validación de campos (400), login correcto e incorrecto (401) |
| 2. Cuenta y recargas | Sin token (401), cuenta nueva con saldo 0, recarga, tope de S/ 5000 (422), monto 0 (400) |
| 3. Transferencias | Transferencia (201), reintento con la misma `Idempotency-Key` sin cobrar dos veces (200), clave reutilizada con otro monto (409), saldo correcto, historial del destinatario, saldo insuficiente, límite diario, misma cuenta, cuenta inexistente (404), sin `Idempotency-Key` (400) |
| 4. Administración | Usuario normal en ruta de admin (403), listar cuentas, bloquear, transferir a una cuenta bloqueada (422) y desbloquear |

Cada error se valida también en su formato: `status`, `code` y `detail` (ProblemDetail, RFC 9457).

```bash
# 1. Levantar la API en local
docker compose --profile app up -d --build

# 2. Correr la colección
npx newman run qa/postman/mollet.postman_collection.json -e qa/postman/local.postman_environment.json
```

**En el CI:** el job *Pruebas de API (Postman + Newman)* de GitHub Actions levanta la API con
Docker Compose y corre la colección en cada push. El reporte queda como artefacto `newman-report`.

**Contra producción:** el entorno `produccion.postman_environment.json` no incluye la
contraseña del administrador, así que las pruebas de administración se omiten.

## 2. Prueba de estrés (k6)

`k6/transferencias-estres.js` crea 20 cuentas con S/ 100 cada una y sube hasta 50 usuarios
virtuales transfiriendo entre ellas al mismo tiempo durante 80 segundos. Al final comprueba
que **el dinero se conserva**: la suma de los saldos debe seguir siendo S/ 2000 y ningún saldo
puede quedar negativo. Si el bloqueo pesimista fallara, esa comprobación lo detectaría.

```bash
docker run --rm -i -e BASE_URL=http://host.docker.internal:8080 grafana/k6 run - < qa/k6/transferencias-estres.js
```

Solo contra el entorno local: el plan gratuito de Render no está pensado para carga.

**Resultado en local** (Docker Desktop en una laptop):

| Métrica | Umbral | Resultado |
|---|---|---|
| Transferencias realizadas | — | 17 485 (≈ 205 por segundo) |
| Errores HTTP | < 1 % | 0 % |
| Tiempo de respuesta p95 | < 800 ms | 244 ms |
| Suma de saldos al final | S/ 2000.00 | S/ 2000.00 |
| Saldos negativos | 0 | 0 |
