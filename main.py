#!/usr/bin/env python3
import os
import time 
import threading 
import socket    
import base64
from flask import Flask, request, jsonify, render_template, Response
from kubernetes import client, config
from kubernetes.client.models import V1ConfigMap, V1Secret # Import models for update


app = Flask(__name__)

# Cache configuration
CACHE_TIMEOUT_SECONDS = 60 

# Global Cache Store
APP_LABEL_CACHE = {}
POD_LIST_CACHE = {}
CACHE_LOCK = threading.Lock() # Lock for thread-safe cache access

# Global History Log (In-memory for the current session)
HISTORY_LOG = []
HISTORY_LOCK = threading.Lock()


# -----------------------------
# LOAD MULTIPLE KUBECONFIGS
# -----------------------------
def load_kubeconfig_list():
    """Reads kubeconfig paths from kubeconfig.txt."""
    if not os.path.exists("kubeconfig.txt"):
        return [], []
    with open("kubeconfig.txt") as f:
        paths = [line.strip() for line in f if line.strip()]
        display_names = [os.path.basename(p) for p in paths] 
        return paths, display_names

KUBECONFIG_PATHS, KUBECONFIG_DISPLAY_NAMES = load_kubeconfig_list()
KUBECONFIGS = KUBECONFIG_PATHS 


# -----------------------------
# Build API clients per cluster
# -----------------------------
def get_client(cluster_index):
    """Loads kubeconfig and returns CoreV1Api and AppsV1Api clients."""
    try:
        cfg_path = KUBECONFIGS[int(cluster_index)]
        config.load_kube_config(cfg_path)
        return client.CoreV1Api(), client.AppsV1Api()
    except Exception as e:
        print("ERROR loading client:", e)
        return None, None 

def get_autoscaling_client(cluster_index):
    """Returns AutoscalingV1Api client."""
    try:
        cfg_path = KUBECONFIGS[int(cluster_index)]
        config.load_kube_config(cfg_path)
        return client.AutoscalingV1Api()
    except Exception as e:
        print("ERROR loading Autoscaling client:", e)
        return None

# -----------------------------
# Helper: Utility Functions
# -----------------------------
def duration_to_seconds(duration_str):
    """Converts a duration string (e.g., '5m', '1h') to seconds."""
    if duration_str == 'All':
        return None
    try:
        num = int(duration_str[:-1])
        unit = duration_str[-1].lower()
        if unit == 'm':
            return num * 60
        elif unit == 'h':
            return num * 3600
    except:
        pass
    return None

def port_check(host, port, timeout=1):
    """Attempts to connect to a host and port to check if it's open."""
    try:
        # Check if host is resolvable before attempting socket connection
        socket.gethostbyname(host)
        
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        result = sock.connect_ex((host, port))
        sock.close()
        return result == 0
    except socket.gaierror:
        return False # Hostname resolution failed
    except Exception:
        return False

# -----------------------------
# Centralized K8s Data Caching
# -----------------------------
def get_cached_pods(cid, ns):
    """Fetches and caches the V1PodList for a cluster/namespace."""
    cache_key = (cid, ns)
    current_time = time.time()
    
    with CACHE_LOCK:
        if cache_key in POD_LIST_CACHE:
            pods, timestamp = POD_LIST_CACHE[cache_key]
            if current_time - timestamp < CACHE_TIMEOUT_SECONDS:
                return pods
        
        api_core, _ = get_client(cid)
        if not api_core:
            return None

        try:
            pods = api_core.list_namespaced_pod(ns, _request_timeout=30).items
        except Exception as e:
            print(f"Error fetching pods for caching: {e}")
            return None

        POD_LIST_CACHE[cache_key] = (pods, current_time)
        return pods

def get_cached_app_labels(cid, ns):
    """Fetches application labels from cache or Kubernetes API."""
    cache_key = (cid, ns)
    current_time = time.time()
    
    with CACHE_LOCK:
        if cache_key in APP_LABEL_CACHE:
            labels_list, timestamp = APP_LABEL_CACHE[cache_key]
            if current_time - timestamp < CACHE_TIMEOUT_SECONDS:
                return labels_list
            
        _, api_apps = get_client(cid)
        if not api_apps:
            return []

        app_labels = set()
        try:
            deployments = api_apps.list_namespaced_deployment(ns).items
            for d in deployments:
                app_label = d.spec.selector.match_labels.get("app")
                if d.spec.selector and app_label:
                    app_labels.add(app_label)
                else:
                    # Catch cases where 'app' might not be the key, but another label is used
                    for label in d.spec.selector.match_labels.values():
                        app_labels.add(label)

            labels_list = sorted(list(app_labels))
            APP_LABEL_CACHE[cache_key] = (labels_list, current_time)
            return labels_list

        except Exception as e:
            print(f"Error fetching app labels: {e}")
            return []
# -----------------------------

@app.route("/")
def home():
    return render_template("index.html", clusters=KUBECONFIG_DISPLAY_NAMES)

# -----------------------------
# API: Namespaces
# -----------------------------
@app.route("/api/namespaces")
def api_namespaces():
    cid = request.args.get("cluster")
    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify([])
    try:
        namespaces = [n.metadata.name for n in api_core.list_namespace().items]
        return jsonify(sorted(namespaces))
    except Exception as e:
        print(f"Error fetching namespaces: {e}")
        return jsonify([])

# -----------------------------
# API: App Labels
# -----------------------------
@app.route("/api/applabels")
def api_applabels():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    return jsonify(get_cached_app_labels(cid, ns))

# -----------------------------
# API: Pods (General list)
# -----------------------------
@app.route("/api/pods")
def api_pods():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    
    pods = get_cached_pods(cid, ns)
    if not pods:
        return jsonify([])

    result = []
    for p in pods:
        creation_time = p.metadata.creation_timestamp.timestamp()
        uptime_seconds = int(time.time() - creation_time)
        uptime_display = f"{uptime_seconds // 3600}h {(uptime_seconds % 3600) // 60}m"
        
        container_statuses = p.status.container_statuses or []
        ready_count = sum(1 for c in container_statuses if c.ready)
        total_containers = len(p.spec.containers)
        restarts_count = sum(c.restart_count for c in container_statuses)
        
        result.append({
            "name": p.metadata.name,
            "status": p.status.phase,
            "ready": f"{ready_count}/{total_containers}",
            "restarts": restarts_count,
            "ip": p.status.pod_ip,
            "node": p.spec.node_name,
            "uptime": uptime_display,
            "raw_restarts": [c.restart_count for c in container_statuses]
        })
    return jsonify(result)

# -----------------------------
# API: Unhealthy Pods
# -----------------------------
@app.route("/api/unhealthypods")
def api_unhealthypods():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    
    pods = get_cached_pods(cid, ns)
    if not pods:
        return jsonify([])

    result = []
    for p in pods:
        container_statuses = p.status.container_statuses or []
        is_unhealthy = p.status.phase in ["Pending", "Failed"] or \
                       any(c.restart_count > 0 for c in container_statuses) or \
                       (p.status.phase == "Running" and container_statuses and not all(c.ready for c in container_statuses))
        
        if is_unhealthy:
            reason = p.status.reason
            message = p.status.message
            
            if p.status.phase == "Pending":
                for status in container_statuses:
                    if status.state.waiting:
                        reason = status.state.waiting.reason
                        message = status.state.waiting.message
                        break
                for condition in p.status.conditions or []:
                    if condition.type == 'PodScheduled' and condition.status == 'False':
                        reason = condition.reason or "NotScheduled"
                        message = condition.message or "Waiting for node assignment."
                        break

            creation_time = p.metadata.creation_timestamp.timestamp()
            uptime_seconds = int(time.time() - creation_time)
            uptime_display = f"{uptime_seconds // 3600}h {(uptime_seconds % 3600) // 60}m"
            
            result.append({
                "name": p.metadata.name,
                "status": p.status.phase,
                "restarts": sum(c.restart_count for c in container_statuses),
                "node": p.spec.node_name,
                "uptime": uptime_display,
                "reason": reason or "N/A",
                "message": message or "N/A"
            })
            
    return jsonify(result)

# -----------------------------
# API: Image IDs
# -----------------------------
@app.route("/api/imageids")
def api_imageids():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    
    pods = get_cached_pods(cid, ns)
    if not pods:
        return jsonify({"images": [], "containers": []})

    image_data = []
    container_names = set()

    for p in pods:
        for c_status in p.status.container_statuses or []:
            image_id = c_status.image_id
            if image_id and 'sha256:' in image_id:
                image_id_short = image_id.split('sha256:')[1][:12]
            else:
                image_id_short = 'N/A'
            
            image_data.append({
                "pod_name": p.metadata.name,
                "container_name": c_status.name,
                "image": c_status.image,
                "image_id": image_id,
                "image_id_short": image_id_short
            })
            container_names.add(c_status.name)

    return jsonify({"images": image_data, "containers": sorted(list(container_names))})

# -----------------------------
# API: Deployment List (Scaling tab data)
# -----------------------------
@app.route("/api/deployments")
def api_deployments():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    
    _, api_apps = get_client(cid)
    api_autoscaling = get_autoscaling_client(cid)
    if not api_apps:
        return jsonify([])

    result = []
    try:
        deployments = api_apps.list_namespaced_deployment(ns).items
        
        hpa_map = {}
        if api_autoscaling:
            try:
                hpas = api_autoscaling.list_namespaced_horizontal_pod_autoscaler(ns).items
                for h in hpas:
                    if h.spec.scale_target_ref.kind == 'Deployment':
                        hpa_map[h.spec.scale_target_ref.name] = h.spec.min_replicas

            except client.ApiException:
                pass

        for d in deployments:
            name = d.metadata.name
            app_label = d.spec.selector.match_labels.get("app") if d.spec.selector else None
            
            desired_replicas = d.spec.replicas
            ready_replicas = d.status.ready_replicas if d.status.ready_replicas is not None else 0
            total_replicas = d.status.replicas if d.status.replicas is not None else 0
            hpa_min = hpa_map.get(name)

            result.append({
                "name": name,
                "app_label": app_label,
                "desired_replicas": desired_replicas,
                "ready_replicas": ready_replicas,
                "total_replicas": total_replicas,
                "hpa_min_replicas": hpa_min
            })
    except Exception as e:
        print(f"Error fetching deployments: {e}")

    return jsonify(result)

# -----------------------------
# API: Scale Deployment (with History Log)
# -----------------------------
@app.route("/api/scale", methods=["POST"])
def api_scale():
    data = request.get_json()
    cid = data.get("cluster")
    ns = data.get("namespace")
    deployment_name = data.get("deployment_name")
    new_replicas = data.get("new_replicas")
    
    _, api_apps = get_client(cid)
    if not api_apps:
        return jsonify({"status": "error", "message": "Could not connect to cluster."}), 500

    try:
        # 1. Update the Deployment scale
        scale = api_apps.read_namespaced_deployment_scale(name=deployment_name, namespace=ns)
        scale.spec.replicas = new_replicas
        api_apps.replace_namespaced_deployment_scale(name=deployment_name, namespace=ns, body=scale)

        # 2. Check if an HPA exists and update minReplicas if scaling down
        hpa_message = "HPA check skipped/unnecessary."
        
        # Determine if we are scaling down (new < old) and if old > 0 to prevent unnecessary HPA updates if scaling from 0 to 1
        is_scaling_down = new_replicas < scale.status.replicas and scale.status.replicas > 0
        
        if is_scaling_down:
            api_autoscaling = get_autoscaling_client(cid)
            if api_autoscaling:
                try:
                    hpas = api_autoscaling.list_namespaced_horizontal_pod_autoscaler(ns).items
                    target_hpa = next((h for h in hpas if h.spec.scale_target_ref.name == deployment_name), None)
                    
                    if target_hpa:
                        if target_hpa.spec.min_replicas is None or new_replicas < target_hpa.spec.min_replicas:
                            target_hpa.spec.min_replicas = new_replicas
                            api_autoscaling.replace_namespaced_horizontal_pod_autoscaler(name=target_hpa.metadata.name, namespace=ns, body=target_hpa)
                            hpa_message = f"and HPA minReplicas updated to {new_replicas}"
                        else:
                            hpa_message = f"HPA minReplicas remains at {target_hpa.spec.min_replicas}"
                    else:
                        hpa_message = "No HPA found."

                except client.ApiException:
                    hpa_message = "HPA check failed (API access issue)."

        # 3. Log the action
        with HISTORY_LOCK:
            HISTORY_LOG.insert(0, {
                "timestamp": time.time(),
                "action": "SCALE",
                "resource": deployment_name,
                "namespace": ns,
                "details": f"Scaled deployment to {new_replicas} replicas. {hpa_message.replace('and ', '')}"
            })

        return jsonify({"status": "success", "message": f"Deployment scaled to {new_replicas}. {hpa_message}", "new_replicas": new_replicas}), 200
    
    except client.ApiException as e:
        return jsonify({"status": "error", "message": f"Kubernetes API Error: {e.reason}"}), 500
    except Exception as e:
        return jsonify({"status": "error", "message": f"Internal Error: {e}"}), 500

# -----------------------------
# API: Status Check (Poll for Scaling)
# -----------------------------
@app.route("/api/deployment/status")
def api_deployment_status():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    deployment_name = request.args.get("deployment_name")
    
    _, api_apps = get_client(cid)
    if not api_apps:
        return jsonify({"status": "error", "message": "Could not connect to cluster."}), 500

    try:
        deployment = api_apps.read_namespaced_deployment(name=deployment_name, namespace=ns)
        desired = deployment.spec.replicas
        ready = deployment.status.ready_replicas if deployment.status.ready_replicas is not None else 0
        total = deployment.status.replicas if deployment.status.replicas is not None else 0

        is_complete = desired == ready and desired == total

        return jsonify({
            "status": "scaling" if not is_complete else "complete",
            "desired_replicas": desired,
            "ready_replicas": ready,
            "total_replicas": total
        })

    except client.ApiException as e:
        return jsonify({"status": "error", "message": f"Kubernetes API Error: {e.reason}"}), 500
    except Exception as e:
        return jsonify({"status": "error", "message": f"Internal Error: {e}"}), 500

# -----------------------------
# API: Restart Pod (with History Log)
# -----------------------------
@app.route("/api/restartpod", methods=["DELETE"])
def api_restart_pod():
    data = request.get_json()
    cid = data.get("cluster")
    ns = data.get("namespace")
    pod_name = data.get("pod_name")

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify({"status": "error", "message": "Could not connect to cluster."}), 500

    try:
        api_core.delete_namespaced_pod(name=pod_name, namespace=ns, body=client.V1DeleteOptions())
        
        # Log the action
        with HISTORY_LOCK:
            HISTORY_LOG.insert(0, {
                "timestamp": time.time(),
                "action": "RESTART_POD",
                "resource": pod_name,
                "namespace": ns,
                "details": "Pod deleted for restart."
            })
            
        return jsonify({"status": "success", "message": f"Pod '{pod_name}' deleted. It should be recreated shortly."}), 200
    except client.ApiException as e:
        if e.status == 404:
            return jsonify({"status": "error", "message": f"Pod '{pod_name}' not found."}), 404
        return jsonify({"status": "error", "message": f"Kubernetes API Error: {e.reason}"}), 500
    except Exception as e:
        return jsonify({"status": "error", "message": f"Internal Error: {e}"}), 500

# -----------------------------
# Helper: Infra Health Check Logic (FIXED KAFKA)
# -----------------------------
def check_infra_health(cid, ns, api_core):
    """Performs real health checks for Kafka and Postgres via port connectivity."""
    health_results = []
    
    # ------------------ KAFKA CHECK (FIXED to use kafka-server CM) ------------------
    try:
        cm = api_core.read_namespaced_config_map(name="kafka-server", namespace=ns)
        # Assuming keys KAFKA_HOST and KAFKA_PORT in the ConfigMap
        kafka_host = cm.data.get("KAFKA_HOST", "kafka")
        kafka_port = int(cm.data.get("KAFKA_PORT", 9092))
        
        if kafka_host and kafka_port:
            if port_check(kafka_host, kafka_port):
                status = "HEALTHY"
                message = f"Port {kafka_port} (TCP) OK. Connectivity check passed."
            else:
                status = "UNHEALTHY"
                message = f"Port {kafka_port} (TCP) FAILED. Cannot connect to Kafka at {kafka_host}."
            
            health_results.append({"name": "Kafka Broker", "host": kafka_host, "status": status, "message": message, "component": "kafka"})
        else:
             health_results.append({"name": "Kafka Broker", "host": "N/A", "status": "UNHEALTHY", "message": "ConfigMap 'kafka-server' missing KAFKA_HOST/KAFKA_PORT data."})

    except client.ApiException as e:
        if e.status == 404:
             health_results.append({"name": "Kafka Broker", "host": "N/A", "status": "NOT FOUND", "message": "ConfigMap 'kafka-server' not found. Cannot determine host."})
        else:
             health_results.append({"name": "Kafka Broker", "host": "N/A", "status": "ERROR", "message": f"K8s API Error fetching Kafka CM: {e.reason}"})
    except Exception as e:
        health_results.append({"name": "Kafka Broker", "host": "N/A", "status": "ERROR", "message": f"General Error: {e}", "component": "kafka"})


    # ------------------ POSTGRES CHECK (Original logic retained) ------------------
    try:
        cm = api_core.read_namespaced_config_map(name="postgres-db", namespace=ns)
        postgres_host = cm.data.get("DB_HOST", "postgres")
        postgres_port = int(cm.data.get("DB_PORT", 5432))
        
        if postgres_host and postgres_port:
            
            if port_check(postgres_host, postgres_port):
                status = "HEALTHY"
                message = f"Port {postgres_port} (TCP) OK. Connectivity check passed."
            else:
                status = "UNHEALTHY"
                message = f"Port {postgres_port} (TCP) FAILED. Cannot connect to Postgres at {postgres_host}."

            health_results.append({"name": "Postgres", "host": postgres_host, "status": status, "message": message, "component": "postgres"})
        else:
             health_results.append({"name": "Postgres", "host": "N/A", "status": "UNHEALTHY", "message": "ConfigMap 'postgres-db' missing DB_HOST/DB_PORT data."})

    except client.ApiException as e:
        if e.status == 404:
             health_results.append({"name": "Postgres", "host": "N/A", "status": "NOT FOUND", "message": "ConfigMap 'postgres-db' not found."})
        else:
             health_results.append({"name": "Postgres", "host": "N/A", "status": "ERROR", "message": f"K8s API Error fetching Postgres CM: {e.reason}"})
    except Exception as e:
        health_results.append({"name": "Postgres", "host": "N/A", "status": "ERROR", "message": f"General Error: {e}", "component": "postgres"})

    return health_results

# -----------------------------
# API: Infra Services
# -----------------------------
@app.route("/api/infraservices")
def api_infra():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify([{"name": "Cluster", "host": "N/A", "status": "ERROR", "message": "Could not connect to cluster."}])

    result = check_infra_health(cid, ns, api_core)

    return jsonify(result)

# -----------------------------
# API: List all CMs/Secrets
# -----------------------------
@app.route("/api/resources-list")
def api_resources_list():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    resource_type = request.args.get("type") 

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify([])
    
    resource_names = []
    try:
        if resource_type == 'cm':
            resources = api_core.list_namespaced_config_map(ns).items
        elif resource_type == 'secret':
            resources = api_core.list_namespaced_secret(ns).items
        else:
            return jsonify([])

        # Filter out automatically created service account tokens and other common system secrets
        if resource_type == 'secret':
            resources = [r for r in resources if r.type not in ['kubernetes.io/service-account-token', 'Opaque', 'helm.sh/release.v1', 'kubernetes.io/dockerconfigjson']]

        resource_names = [r.metadata.name for r in resources]

    except Exception as e:
        print(f"Error fetching resource list: {e}")

    return jsonify(sorted(resource_names))

# -----------------------------
# API: CM/Secret Mapping
# -----------------------------
@app.route("/api/cm-secrets-mapping")
def api_cm_secrets_mapping():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    resource_type = request.args.get("type")
    resource_name = request.args.get("name")

    _, api_apps = get_client(cid)
    if not api_apps:
        return jsonify([])

    consuming_deployments = []
    
    try:
        deployments = api_apps.list_namespaced_deployment(ns).items

        for d in deployments:
            deployment_references_resource = False
            pod_spec = d.spec.template.spec

            # 1. Check volume mounts
            for volume in pod_spec.volumes or []:
                if resource_type == 'cm' and volume.config_map and volume.config_map.name == resource_name:
                    deployment_references_resource = True
                    break
                if resource_type == 'secret' and volume.secret and volume.secret.secret_name == resource_name:
                    deployment_references_resource = True
                    break

            if deployment_references_resource:
                consuming_deployments.append(d.metadata.name)
                continue

            # 2. Check environment variables in containers
            for container in pod_spec.containers:
                for env_var in container.env or []:
                    if env_var.value_from:
                        # Check ConfigMap reference for individual key
                        if resource_type == 'cm' and env_var.value_from.config_map_key_ref and env_var.value_from.config_map_key_ref.name == resource_name:
                            deployment_references_resource = True
                            break
                        # Check Secret reference for individual key
                        if resource_type == 'secret' and env_var.value_from.secret_key_ref and env_var.value_from.secret_key_ref.name == resource_name:
                            deployment_references_resource = True
                            break
                    # Check for envFrom (ConfigMap or Secret)
                    for env_from in container.env_from or []:
                        if resource_type == 'cm' and env_from.config_map_ref and env_from.config_map_ref.name == resource_name:
                            deployment_references_resource = True
                            break
                        if resource_type == 'secret' and env_from.secret_ref and env_from.secret_ref.name == resource_name:
                            deployment_references_resource = True
                            break
                if deployment_references_resource:
                    break
            
            if deployment_references_resource:
                consuming_deployments.append(d.metadata.name)

    except Exception as e:
        print(f"Error fetching deployment references: {e}")
        return jsonify({"error": f"K8s API Error: {e}"})

    return jsonify(sorted(list(set(consuming_deployments))))

# -----------------------------
# API: Get CM/Secret Content
# -----------------------------
@app.route("/api/resource/content")
def api_resource_content():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    resource_type = request.args.get("type")
    resource_name = request.args.get("name")

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify({})

    try:
        if resource_type == 'cm':
            resource = api_core.read_namespaced_config_map(name=resource_name, namespace=ns)
            return jsonify(resource.data or {})
        
        elif resource_type == 'secret':
            resource = api_core.read_namespaced_secret(name=resource_name, namespace=ns)
            # Secrets data is base64 encoded. Decode for display/editing
            decoded_data = {}
            for k, v in (resource.data or {}).items():
                try:
                    # Kubernetes V1Secret data values are bytes, so base64 decode and then decode to utf-8 string
                    decoded_data[k] = base64.b64decode(v).decode('utf-8')
                except Exception:
                    # Handle keys that might not be valid base64/utf-8 if necessary
                    decoded_data[k] = f"--- [DECODING ERROR] ---" 
            return jsonify(decoded_data)

        return jsonify({})

    except client.ApiException as e:
        if e.status == 404:
            return jsonify({"error": f"{resource_type.upper()} '{resource_name}' not found."}), 404
        return jsonify({"error": f"Kubernetes API Error: {e.reason}"}), 500
    except Exception as e:
        return jsonify({"error": f"Internal Error: {e}"}), 500

# -----------------------------
# API: Update CM/Secret Content (with History Log)
# -----------------------------
@app.route("/api/resource/update", methods=["PUT"])
def api_resource_update():
    data = request.get_json()
    cid = data.get("cluster")
    ns = data.get("namespace")
    resource_type = data.get("resource_type")
    resource_name = data.get("resource_name")
    new_data = data.get("new_data", {})

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify({"status": "error", "message": "Could not connect to cluster."}), 500

    try:
        updated_keys = list(new_data.keys())
        
        if resource_type == 'cm':
            # 1. Read current CM to get metadata
            current_cm = api_core.read_namespaced_config_map(name=resource_name, namespace=ns)
            
            # 2. Create the V1ConfigMap object with updated data and original metadata
            updated_cm = V1ConfigMap(
                api_version="v1",
                kind="ConfigMap",
                metadata=current_cm.metadata,
                data=new_data
            )
            
            # 3. Replace the resource
            api_core.replace_namespaced_config_map(name=resource_name, namespace=ns, body=updated_cm)
            
        elif resource_type == 'secret':
            # 1. Read current Secret to get metadata
            current_secret = api_core.read_namespaced_secret(name=resource_name, namespace=ns)
            
            # 2. Base64 encode the new data
            encoded_data = {k: base64.b64encode(v.encode('utf-8')).decode('utf-8') for k, v in new_data.items()}
            
            # 3. Create the V1Secret object with updated data and original metadata/type
            updated_secret = client.V1Secret(
                api_version="v1",
                kind="Secret",
                metadata=current_secret.metadata,
                data=encoded_data,
                type=current_secret.type
            )
            
            # 4. Replace the resource
            api_core.replace_namespaced_secret(name=resource_name, namespace=ns, body=updated_secret)
            
        # Log the action
        with HISTORY_LOCK:
            HISTORY_LOG.insert(0, {
                "timestamp": time.time(),
                "action": f"UPDATE_{resource_type.upper()}",
                "resource": resource_name,
                "namespace": ns,
                "details": f"Updated keys: {', '.join(updated_keys)}"
            })
            
        return jsonify({"status": "success", "message": f"{resource_type.upper()} '{resource_name}' updated successfully. Consuming deployments may need a restart to pick up changes."}), 200

    except client.ApiException as e:
        return jsonify({"status": "error", "message": f"Kubernetes API Error: {e.reason} - {e.body}"}), 500
    except Exception as e:
        return jsonify({"status": "error", "message": f"Internal Error: {e}"}), 500


# -----------------------------
# API: History Log
# -----------------------------
@app.route("/api/history")
def api_history():
    # Note: History is not filtered by cluster/namespace in this simple in-memory implementation.
    # It shows all actions for the current session.
    with HISTORY_LOCK:
        formatted_log = []
        for item in HISTORY_LOG:
            # Create a copy and format the timestamp
            log_item = item.copy()
            log_item['time_display'] = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(item['timestamp']))
            formatted_log.append(log_item)
        return jsonify(formatted_log)

# -----------------------------
# STATIC LOG FETCH 
# -----------------------------
@app.route("/api/logs")
def api_logs():
    cid = request.args.get("cluster")
    ns = request.args.get("namespace")
    app_label = request.args.get("app")
    duration = request.args.get("duration")

    api_core, _ = get_client(cid)
    if not api_core:
        return jsonify({"logs": "Error: Could not connect to cluster."})

    time_limit_seconds = duration_to_seconds(duration)
    
    pods = get_cached_pods(cid, ns)
    if not pods:
        return jsonify({"logs": f"Error: No pods found in namespace {ns}."})
    
    target_pods = [
        p.metadata.name for p in pods 
        if p.metadata.labels and (p.metadata.labels.get("app") == app_label or app_label in p.metadata.labels.values()) and p.status.phase == "Running"
    ]
    
    if not target_pods:
        return jsonify({"logs": f"Error: No Running pods found with label matching '{app_label}'."})

    combined_logs = []
    log_options = {}

    if time_limit_seconds is not None:
        log_options['since_seconds'] = time_limit_seconds

    for pod_name in target_pods:
        try:
            containers = api_core.read_namespaced_pod(pod_name, ns).spec.containers
            container_names = [c.name for c in containers]

            for container_name in container_names:
                log_options['container'] = container_name
                log_data = api_core.read_namespaced_pod_log(
                    pod_name,
                    ns,
                    **log_options,
                    _preload_content=False,
                    timestamps=True
                ).read().decode('utf-8')
                
                for line in log_data.splitlines():
                    if line:
                        try:
                            parts = line.split(' ', 1)
                            iso_time = parts[0]
                            message = parts[1]
                            combined_logs.append(f"[{iso_time}] {pod_name}/{container_name}: {message}")
                        except IndexError:
                            combined_logs.append(f"| {pod_name}/{container_name}: {line}")


        except client.ApiException as e:
            if e.status == 404:
                log_message = f"[{pod_name}/{container_name}] Error: Container/Pod not found."
            else:
                 log_message = f"[{pod_name}/{container_name}] Error fetching logs: {e.reason}"
            combined_logs.append(log_message)
        except Exception as e:
            combined_logs.append(f"[{pod_name}/unknown] General error: {e}")

    def log_sort_key(log_entry):
        try:
            timestamp_str = log_entry.split(']')[0][1:]
            return timestamp_str
        except:
            return log_entry

    combined_logs.sort(key=log_sort_key)
    
    return jsonify({"logs": "\n".join(combined_logs)})

if __name__ == "__main__":
    # Ensure base64 is imported for secret handling
    if 'base64' not in globals():
        import base64
        
    app.run(host="0.0.0.0", port=5000, debug=False)
