// Prueba de estrés de transferencias con k6.
//
// Idea: muchos usuarios transfiriendo al mismo tiempo entre sí. Al final se comprueba
// que el dinero se conserva: la suma de todos los saldos debe ser igual a lo recargado.
// Si el bloqueo pesimista fallara, aparecerían saldos negativos o dinero "creado".
//
// Ejecutar SOLO contra tu entorno local (docker compose --profile app up -d):
//   docker run --rm -i -e BASE_URL=http://host.docker.internal:8080 grafana/k6 run - < qa/k6/transferencias-estres.js
// No la corras contra producción: el plan gratuito de Render no está pensado para carga.

import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const USERS = 20;             // cuentas que participan
const DEPOSIT = 100;          // saldo inicial de cada una (S/)
const AMOUNT = 0.01;          // monto pequeño: no se agota el saldo ni el límite diario

const businessRejections = new Counter('rechazos_de_negocio');

export const options = {
  scenarios: {
    transferencias: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '20s', target: 25 },  // sube a 25 usuarios virtuales
        { duration: '40s', target: 50 },  // sube a 50 y se mantiene la carga
        { duration: '20s', target: 0 },   // baja
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],                         // menos de 1 % de errores
    'http_req_duration{name:transferir}': ['p(95)<800'],    // 95 % de transferencias en menos de 800 ms
    checks: ['rate>0.99'],
  },
};

const json = (token) => ({
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
});

// setup(): crea las cuentas y les recarga saldo. Corre una sola vez antes de la carga.
export function setup() {
  const run = Date.now().toString(36);
  const users = [];
  for (let i = 0; i < USERS; i++) {
    const reg = http.post(`${BASE_URL}/api/v1/auth/register`, JSON.stringify({
      email: `k6-${run}-${i}@mollet.dev`, password: 'ClaveSegura123', fullName: `Usuario k6 ${i}`,
    }), json());
    const token = reg.json('accessToken');
    http.post(`${BASE_URL}/api/v1/accounts/me/deposits`, JSON.stringify({ amount: DEPOSIT }), json(token));
    const account = http.get(`${BASE_URL}/api/v1/accounts/me`, json(token)).json('accountNumber');
    users.push({ token, account });
  }
  return { users, run };
}

// Cada usuario virtual elige una cuenta origen y otra destino al azar y transfiere.
export default function (data) {
  const { users } = data;
  const from = Math.floor(Math.random() * users.length);
  let to = Math.floor(Math.random() * (users.length - 1));
  if (to >= from) to++;

  const res = http.post(`${BASE_URL}/api/v1/transfers`, JSON.stringify({
    targetAccountNumber: users[to].account, amount: AMOUNT, description: 'k6',
  }), {
    ...json(users[from].token),
    headers: { ...json(users[from].token).headers, 'Idempotency-Key': `k6-${data.run}-${__VU}-${__ITER}` },
    tags: { name: 'transferir' },
    responseCallback: http.expectedStatuses(201, 422), // 422 = regla de negocio, no es una falla del servidor
  });

  if (res.status === 422) businessRejections.add(1);
  check(res, { 'transferencia aceptada o rechazada por regla de negocio': (r) => r.status === 201 || r.status === 422 });
}

// teardown(): verifica que el dinero se conserva y que ningún saldo quedó negativo.
export function teardown(data) {
  let total = 0;
  let negatives = 0;
  for (const u of data.users) {
    const balance = Number(http.get(`${BASE_URL}/api/v1/accounts/me`, json(u.token)).json('balance'));
    total += balance;
    if (balance < 0) negatives++;
  }
  const expected = USERS * DEPOSIT;
  const ok = Math.abs(total - expected) < 0.001 && negatives === 0;
  console.log(`Suma de saldos: S/ ${total.toFixed(2)} (esperado S/ ${expected.toFixed(2)}), saldos negativos: ${negatives}`);
  if (!ok) {
    throw new Error('El dinero no se conservó: revisar la concurrencia de las transferencias');
  }
}
