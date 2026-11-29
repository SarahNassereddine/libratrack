#!/usr/bin/env bash
# Deploy LibraTrack to the Kubernetes cluster of the current kubectl context
# (minikube, Docker Desktop, AKS, EKS, GKE...).
# Usage: ./scripts/deploy-k8s.sh <registry-user> [tag] [registry]
set -euo pipefail
USER_NS=${1:?registry user/namespace required}
TAG=${2:-1.0.0}
REGISTRY=${3:-docker.io}
cd "$(dirname "$0")/../k8s"

# point the manifests at the published images
for svc in auth-service catalog-service loan-service web-ui; do
  sed -i.bak -E "s#newName: .*/$svc, newTag: \"[^\"]*\"#newName: $REGISTRY/$USER_NS/$svc, newTag: \"$TAG\"#" kustomization.yaml
done
rm -f kustomization.yaml.bak

kubectl apply -k .
echo "Waiting for databases and services to become ready..."
kubectl -n libratrack rollout status statefulset/auth-db statefulset/catalog-db statefulset/loan-db --timeout=180s
for d in auth-service catalog-service loan-service web-ui; do kubectl -n libratrack rollout status deploy/$d --timeout=180s; done
kubectl -n libratrack get pods,svc,ingress,hpa
echo
echo "Open the app with:  kubectl -n libratrack port-forward svc/web-ui 8080:3000   ->  http://localhost:8080"
