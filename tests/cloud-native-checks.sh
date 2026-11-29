#!/usr/bin/env bash
# Cloud-native behaviour checks for the docker compose deployment.
# Run from the microservices/ folder after "docker compose up -d".
set -u
cd "$(dirname "$0")/../microservices"
PASS=0; FAIL=0
ok()   { echo "  ✔ $1"; PASS=$((PASS+1)); }
bad()  { echo "  ✘ $1"; FAIL=$((FAIL+1)); }
check(){ if eval "$2" >/dev/null 2>&1; then ok "$1"; else bad "$1"; fi; }
inweb(){ docker compose exec -T web-ui wget -qO- "$@"; }
set -a; . ./.env; set +a
# sql <db-service> <user> <database> <password> <query>
sql(){ docker compose exec -T -e PGPASSWORD="$4" "$1" psql -U "$2" -d "$3" -h localhost -Atc "$5"; }

echo "== 1. All containers running and healthy"
docker compose ps --format "table {{.Service}}\t{{.Status}}"
check "7 containers healthy" '[ "$(docker compose ps --format "{{.Status}}" | grep -c healthy)" -eq 7 ]'

echo "== 2. Database per service: each database holds only its own tables"
Q="SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'"
T_AUTH=$(sql auth-db auth_user auth_db "$AUTH_DB_PASSWORD" "$Q")
T_CAT=$(sql catalog-db catalog_user catalog_db "$CATALOG_DB_PASSWORD" "$Q")
T_LOAN=$(sql loan-db loan_user loan_db "$LOAN_DB_PASSWORD" "$Q")
echo "    auth_db    -> $T_AUTH"
echo "    catalog_db -> $T_CAT"
echo "    loan_db    -> $T_LOAN"
check "auth_db holds only users" '[ "$T_AUTH" = "users" ]'
check "catalog_db holds only books, reviews" '[ "$T_CAT" = "books,reviews" ]'
check "loan_db holds only loans" '[ "$T_LOAN" = "loans" ]'

echo "== 3. Internal REST APIs (called from inside the backend network)"
inweb http://auth-service:4001/health; echo
inweb http://catalog-service:4002/api/books?q=cloud | head -c 220; echo " ..."
check "catalog API returns JSON books" 'inweb "http://catalog-service:4002/api/books" | grep -q "\"books\""'
check "admin API rejects anonymous calls (401)" '! inweb http://loan-service:4003/api/loans'
check "internal endpoint rejects calls without service token (403)" '! inweb -O- --post-data="" http://catalog-service:4002/internal/books/1/reserve'
TOKEN=$(inweb --header='Content-Type: application/json' --post-data='{"email":"admin@libratrack.edu","password":"Admin@123"}' http://auth-service:4001/api/auth/login | sed -E 's/.*"token":"([^"]+)".*/\1/')
check "login API issues a JWT" '[ ${#TOKEN} -gt 100 ]'
check "JWT from auth-service is accepted by loan-service" 'inweb --header="Authorization: Bearer $TOKEN" http://loan-service:4003/api/stats | grep -q active_loans'

echo "== 4. Backend is not exposed: only web-ui publishes a port"
check "only one published port" '[ "$(docker compose ps --format "{{.Ports}}" | grep -c "0.0.0.0")" -eq 1 ]'

echo "== 5. Horizontal scaling: run 3 replicas of catalog-service"
docker compose up -d --no-build --scale catalog-service=3 catalog-service >/dev/null 2>&1
sleep 12
docker compose ps catalog-service --format "table {{.Name}}\t{{.Status}}"
check "3 catalog replicas healthy" '[ "$(docker compose ps catalog-service --format "{{.Status}}" | grep -c healthy)" -eq 3 ]'
check "site works while load-balanced over replicas" 'for i in 1 2 3 4 5 6; do curl -sf http://localhost:${WEB_PORT:-3000}/books >/dev/null || exit 1; done'
docker compose up -d --no-build --scale catalog-service=1 catalog-service >/dev/null 2>&1

echo "== 6. Resilience: loan-service stopped, catalog keeps working"
docker compose stop loan-service >/dev/null 2>&1
check "catalog page still served (200)" '[ "$(curl -s -o /dev/null -w "%{http_code}" http://localhost:${WEB_PORT:-3000}/books)" = 200 ]'
check "book page still served (200)" '[ "$(curl -s -o /dev/null -w "%{http_code}" http://localhost:${WEB_PORT:-3000}/books/1)" = 200 ]'
docker compose start loan-service >/dev/null 2>&1
sleep 8
check "loan-service back and healthy" 'docker compose ps loan-service --format "{{.Status}}" | grep -q healthy'

echo "== 7. Self-healing: a crashed container is restarted automatically"
docker compose exec -T auth-service kill 1 >/dev/null 2>&1
sleep 10
check "auth-service restarted by restart policy" 'docker compose ps auth-service --format "{{.Status}}" | grep -q Up'

echo "== 8. Persistence: data survives 'docker compose down' + 'up' (named volumes)"
before=$(sql auth-db auth_user auth_db "$AUTH_DB_PASSWORD" "SELECT COUNT(*) FROM users")
docker compose down >/dev/null 2>&1
docker compose up -d --no-build --wait >/dev/null 2>&1
after=$(sql auth-db auth_user auth_db "$AUTH_DB_PASSWORD" "SELECT COUNT(*) FROM users")
echo "    users before=$before after=$after"
check "user accounts persisted" '[ "$before" = "$after" ] && [ "$before" -ge 3 ]'

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
