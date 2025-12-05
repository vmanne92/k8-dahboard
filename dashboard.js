// Global variables for intervals
let logIntervalId = null; 
let infraIntervalId = null; 

// Global data store for Image IDs
let globalImageIdData = []; 

// Globals for Logs Tab Searchable Dropdown
let ALL_APP_LABELS = [];
let SELECTED_APP_LABEL = ""; 

// Globals for CM/Secret Searchable Dropdown
let ALL_RESOURCES = []; 
let SELECTED_RESOURCE_NAME = ""; 
let SELECTED_RESOURCE_TYPE = "cm"; // Default to ConfigMap
let EDIT_RESOURCE_DATA = {}; // Global store for the resource data being edited

const POLL_INTERVAL = 3000; // 3 seconds for scaling status polling
const INFRA_REFRESH_INTERVAL = 10000; // 10 seconds for infra refresh

function showLoader(id) {
    document.getElementById(id).classList.remove("hidden");
}
function hideLoader(id) {
    document.getElementById(id).classList.add("hidden");
}
function stopLogInterval() {
    if (logIntervalId) {
        clearInterval(logIntervalId);
        logIntervalId = null;
        // Reset the button appearance
        $("#fetchLogsBtn").html('<i class="bi bi-download"></i> Fetch Logs').removeClass('btn-danger').addClass('btn-primary');
    }
}
function stopInfraInterval() {
    if (infraIntervalId) {
        clearInterval(infraIntervalId);
        infraIntervalId = null;
        // Reset the button label
        $("#refreshInfraBtn").html('<i class="bi bi-arrow-repeat"></i> Refresh Data');
    }
}

/* -------------------------------------
   HELPER: Generic Search Filter Function
   ------------------------------------- */
function filterTableBySearch(tableSelector, searchInput) {
    const searchTerm = $(searchInput).val().toLowerCase();
    const tableBody = $(tableSelector).find('tbody tr');

    tableBody.each(function() {
        const rowText = $(this).text().toLowerCase();
        if (rowText.includes(searchTerm)) {
            $(this).show();
        } else {
            $(this).hide();
        }
    });
}

/* -------------------------------------
   LOG FETCHING CORE FUNCTION (Callable by Interval)
   ------------------------------------- */
function fetchLogsSnapshot() {
    const clusterName = $("#clusterSelect").val();
    const namespace = $("#namespaceSelect").val();
    const appName = SELECTED_APP_LABEL; 
    const duration = $("#logDurationSelect").val();
    const logContainer = document.getElementById('logsOutput');

    if (!clusterName || !namespace || !appName) {
        logContainer.textContent = "ERROR: Please select a valid Cluster, Namespace, and Deployment.";
        stopLogInterval();
        return;
    }

    if (!logIntervalId) {
        logContainer.textContent = `Fetching logs for app=${appName} (Duration: ${duration})...`;
        showLoader("logsLoader");
    }

    const url = `/api/logs?cluster=${clusterName}&namespace=${namespace}&app=${appName}&duration=${duration}`;
    
    $.get(url, function(data) {
        hideLoader("logsLoader");
        logContainer.textContent = data.logs;
        logContainer.scrollTop = logContainer.scrollHeight;

        if (logIntervalId) {
            $("#fetchLogsBtn").html('<i class="bi bi-stop-circle"></i> Stop Tail').removeClass('btn-primary').addClass('btn-danger');
        }
    })
    .fail(function(jqXHR, textStatus, errorThrown) {
        hideLoader("logsLoader");
        logContainer.textContent = `[FETCH ERROR] Failed to fetch logs: ${textStatus} - ${errorThrown}`;
        stopLogInterval(); // Stop on error
    });
}

/* -------------------------------------
   PODS TAB FUNCTIONALITY
   ------------------------------------- */
function loadPods() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    showLoader("podsLoader");
    $("#podsTable").html(`<thead><tr><th>Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>IP</th><th>Node</th><th>Uptime</th></tr></thead><tbody><tr><td colspan="7" class="text-center text-muted">Loading Pods...</td></tr></tbody>`);

    $.get(`/api/pods?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("podsLoader");
        let bodyHtml = '';
        data.forEach(p => {
            let statusClass = '';
            if (p.status === 'Running' && (p.raw_restarts === undefined || p.raw_restarts.every(r => r === 0))) {
                statusClass = 'text-success';
            } else if (p.status === 'Pending' || p.status === 'CrashLoopBackOff' || p.restarts > 0) {
                statusClass = 'text-danger';
            } else {
                statusClass = 'text-warning';
            }
            bodyHtml += `<tr>
                <td>${p.name}</td>
                <td class="${statusClass} fw-bold">${p.status}</td>
                <td>${p.ready}</td>
                <td class="${p.restarts > 0 ? 'text-danger fw-bold' : ''}">${p.restarts}</td>
                <td>${p.ip || 'N/A'}</td>
                <td>${p.node || 'N/A'}</td>
                <td>${p.uptime}</td>
            </tr>`;
        });
        
        if (data.length === 0) {
             bodyHtml = '<tr><td colspan="7" class="text-center text-muted">No pods found in this namespace.</td></tr>';
        }

        $("#podsTable").html(`
            <thead><tr><th>Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>IP</th><th>Node</th><th>Uptime</th></tr></thead>
            <tbody>${bodyHtml}</tbody>`);
        
        filterTableBySearch('#podsTable', '#podSearchInput'); // Apply search filter
    }).fail(() => {
        hideLoader("podsLoader");
        $("#podsTable").html(`<thead><tr><th>Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>IP</th><th>Node</th><th>Uptime</th></tr></thead><tbody><tr><td colspan="7" class="text-center text-danger">Error fetching pods.</td></tr></tbody>`);
    });
}

function loadUnhealthyPods() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    showLoader("unhealthyLoader");
    $("#unhealthyTable").html(`<thead><tr><th>Name</th><th>Status</th><th>Restarts</th><th>Node</th><th>Uptime</th><th>Reason</th><th>Message</th></tr></thead><tbody><tr><td colspan="7" class="text-center text-muted">Loading Unhealthy Pods...</td></tr></tbody>`);

    $.get(`/api/unhealthypods?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("unhealthyLoader");
        let bodyHtml = '';
        data.forEach(p => {
            let statusClass = 'text-warning';
            if (p.status === 'Pending' || p.restarts > 0) {
                statusClass = 'text-danger';
            } else if (p.status === 'Running') {
                statusClass = 'text-warning'; 
            }
            bodyHtml += `<tr class="${p.status === 'Pending' || p.restarts > 0 ? 'table-danger' : 'table-warning'}">
                <td>${p.name}</td>
                <td class="${statusClass} fw-bold">${p.status}</td>
                <td class="${p.restarts > 0 ? 'text-danger fw-bold' : ''}">${p.restarts}</td>
                <td>${p.node || 'N/A'}</td>
                <td>${p.uptime}</td>
                <td>${p.reason}</td>
                <td>${p.message}</td>
            </tr>`;
        });
        
        if (data.length === 0) {
             bodyHtml = '<tr><td colspan="7" class="text-center text-success">No unhealthy or pending pods found. Great job!</td></tr>';
        }

        $("#unhealthyTable").html(`
            <thead><tr><th>Name</th><th>Status</th><th>Restarts</th><th>Node</th><th>Uptime</th><th>Reason</th><th>Message</th></tr></thead>
            <tbody>${bodyHtml}</tbody>`);
        
        filterTableBySearch('#unhealthyTable', '#unhealthySearchInput'); 
    }).fail(() => {
        hideLoader("unhealthyLoader");
        $("#unhealthyTable").html(`<thead><tr><th>Name</th><th>Status</th><th>Restarts</th><th>Node</th><th>Uptime</th><th>Reason</th><th>Message</th></tr></thead><tbody><tr><td colspan="7" class="text-center text-danger">Error fetching unhealthy pods.</td></tr></tbody>`);
    });
}


/* -------------------------------------
   IMAGE IDs FUNCTIONALITY
   ------------------------------------- */
function loadImageIDs() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    showLoader("imagesLoader");
    $("#containerSelect").html('<option value="ALL">--- All Containers (Loading...) ---</option>');
    $("#imagesTable tbody").html('<tr><td colspan="4" class="text-center text-muted">Loading Image IDs...</td></tr>');

    $.get(`/api/imageids?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("imagesLoader");
        globalImageIdData = data.images; 
        
        // Populate container filter dropdown
        let containerHtml = '<option value="ALL">--- All Containers ---</option>';
        data.containers.forEach(c => containerHtml += `<option value="${c}">${c}</option>`);
        $("#containerSelect").html(containerHtml);

        filterAndDisplayImageIDs(); // Initial display
    }).fail(() => {
        hideLoader("imagesLoader");
        $("#imagesTable tbody").html('<tr><td colspan="4" class="text-center text-danger">Error fetching image IDs.</td></tr>');
    });
}

function filterAndDisplayImageIDs() {
    const selectedContainer = $("#containerSelect").val();
    const searchTerm = $("#imageSearchInput").val().toLowerCase();
    
    let filteredData = globalImageIdData.filter(item => {
        const containerMatch = selectedContainer === 'ALL' || item.container_name === selectedContainer;
        const searchMatch = item.pod_name.toLowerCase().includes(searchTerm) || 
                            item.image.toLowerCase().includes(searchTerm) ||
                            item.image_id_short.toLowerCase().includes(searchTerm);
        return containerMatch && searchMatch;
    });

    let bodyHtml = '';
    if (filteredData.length === 0) {
        bodyHtml = '<tr><td colspan="4" class="text-center text-muted">No images match your filters.</td></tr>';
    } else {
        filteredData.forEach(item => {
            bodyHtml += `<tr>
                <td>${item.pod_name}</td>
                <td>${item.container_name}</td>
                <td><span class="small font-monospace">${item.image}</span></td>
                <td><span class="small font-monospace">${item.image_id_short}</span></td>
            </tr>`;
        });
    }

    $("#imagesTable tbody").html(bodyHtml);
}

/* -------------------------------------
   REPLICAS SCALING FUNCTIONALITY
   ------------------------------------- */

function loadReplicasScaling() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    $("#scalingMessage").empty();
    showLoader("scalingLoader");
    $("#scalingTable").empty();

    $.get(`/api/deployments?cluster=${cid}&namespace=${ns}`, function (data) {
        hideLoader("scalingLoader");

        let bodyHtml = '';
        let tableHtml = `
            <thead>
                <tr>
                    <th>Deployment Name</th>
                    <th>App Label</th>
                    <th>Desired Replicas / HPA Min</th>
                    <th>Ready Pods</th>
                    <th>New Replicas</th>
                    <th>Action</th>
                </tr>
            </thead>
            <tbody>`;

        if (data.length === 0) {
            bodyHtml += '<tr><td colspan="6" class="text-center text-muted">No deployments found in this namespace.</td></tr>';
        } else {
            data.forEach(d => {
                const desired = d.desired_replicas || 0;
                const hpaMin = d.hpa_min_replicas !== undefined && d.hpa_min_replicas !== null ? d.hpa_min_replicas : 0; 
                const ready = d.ready_replicas || 0;
                const total = d.total_replicas || 0;
                const hpaMinDisplay = d.hpa_min_replicas !== undefined && d.hpa_min_replicas !== null ? d.hpa_min_replicas : 'N/A';
                const replicasInputId = `replicas-input-${d.name}`;

                bodyHtml += `<tr>
                    <td>${d.name}</td>
                    <td>${d.app_label || 'N/A'}</td>
                    <td>${desired} / <span class="${hpaMinDisplay !== 'N/A' ? 'text-primary' : 'text-muted'}">${hpaMinDisplay}</span></td>
                    <td class="${ready === desired ? 'text-success' : 'text-warning'}">${ready}/${total}</td>
                    <td>
                        <input type="number" id="${replicasInputId}" class="form-control form-control-sm w-auto d-inline-block" 
                               value="${desired}" min="${hpaMin}" style="width: 80px;">
                    </td>
                    <td>
                        <button class="btn btn-sm btn-warning scale-btn" 
                                data-deployment-name="${d.name}" 
                                data-cluster-id="${cid}" 
                                data-namespace="${ns}"
                                data-input-id="${replicasInputId}"
                                data-current-replicas="${desired}"
                                data-hpa-min="${hpaMin}"
                                title="Scale deployment to the new replica count.">
                            Scale
                        </button>
                    </td>
                </tr>`;
            });
        }

        tableHtml += bodyHtml + `</tbody>`;
        $("#scalingTable").html(tableHtml);

        // Attach event listener
        $(".scale-btn").off('click').on('click', function() {
            const deploymentName = $(this).data('deployment-name');
            const clusterId = $(this).data('cluster-id');
            const namespace = $(this).data('namespace');
            const inputId = $(this).data('input-id');
            const hpaMin = $(this).data('hpa-min');
            handleDeploymentScaling(clusterId, namespace, deploymentName, inputId, hpaMin, $(this));
        });

        // Apply search filter after rendering the base data
        filterTableBySearch('#scalingTable', $('#scalingSearchInput'));
    })
    .fail(function() {
        hideLoader("scalingLoader");
        $("#scalingTable").html(`
            <thead><tr><th colspan="6">Deployment Name</th></tr></thead>
            <tbody><tr><td colspan="6" class="text-center text-danger">Error fetching deployments for scaling.</td></tr></tbody>`);
    });
}

function handleDeploymentScaling(cid, ns, deploymentName, inputId, hpaMin, button) {
    const newReplicas = parseInt($(`#${inputId}`).val());
    const currentReplicas = parseInt(button.data('current-replicas'));

    if (isNaN(newReplicas) || newReplicas < 0 || newReplicas < hpaMin) {
        $("#scalingMessage").html(`<div class="alert alert-danger p-2">Invalid replica count. Must be a positive number and not less than the HPA min replicas (${hpaMin}).</div>`);
        $(`#${inputId}`).val(currentReplicas); // Reset input value
        return;
    }

    if (newReplicas === currentReplicas) {
        $("#scalingMessage").html('<div class="alert alert-info p-2">Replica count is already the desired value.</div>');
        return;
    }

    button.prop('disabled', true).html('<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Scaling...');
    $("#scalingMessage").empty();

    $.ajax({
        url: '/api/scale',
        type: 'POST',
        contentType: 'application/json',
        data: JSON.stringify({
            cluster: cid,
            namespace: ns,
            deployment_name: deploymentName,
            new_replicas: newReplicas
        }),
        success: function(response) {
            $("#scalingMessage").html(`<div class="alert alert-success p-2">${response.message}</div>`);
            // Start polling for status
            checkDeploymentStatus(cid, ns, deploymentName, button, newReplicas);
            // After successful action, reload history
            loadHistory(); 
        },
        error: function(jqXHR) {
            const error = jqXHR.responseJSON ? jqXHR.responseJSON.message : 'Unknown error during scale.';
            $("#scalingMessage").html(`<div class="alert alert-danger p-2">Scale failed: ${error}</div>`);
            button.prop('disabled', false).html('Scale');
            // Re-load the data to show the actual state
            loadReplicasScaling();
        }
    });
}

function checkDeploymentStatus(cid, ns, deploymentName, button, expectedReplicas) {
    let pollAttempts = 0;
    const maxPollAttempts = 30; // Max 30 polls * 3 seconds = 90 seconds

    function poll() {
        if (pollAttempts >= maxPollAttempts) {
            button.prop('disabled', false).html('Scale');
            $("#scalingMessage").html('<div class="alert alert-warning p-2">Scaling timeout or failed to converge. Refresh data to see current status.</div>');
            return;
        }

        $.get(`/api/deployment/status?cluster=${cid}&namespace=${ns}&deployment_name=${deploymentName}`, function(data) {
            if (data.status === 'complete' && data.desired_replicas === expectedReplicas) {
                button.prop('disabled', false).html('Scale');
                $("#scalingMessage").html('<div class="alert alert-success p-2">Deployment scaled successfully and ready.</div>');
                loadReplicasScaling(); // Reload all data to refresh the table row
            } else if (data.status === 'scaling') {
                button.html(`<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Scaling (${data.ready_replicas}/${data.desired_replicas})...`);
                pollAttempts++;
                setTimeout(poll, POLL_INTERVAL);
            } else {
                 button.prop('disabled', false).html('Scale');
                 $("#scalingMessage").html('<div class="alert alert-warning p-2">Scaling status check failed. Please refresh data.</div>');
            }
        }).fail(() => {
            button.prop('disabled', false).html('Scale');
            $("#scalingMessage").html('<div class="alert alert-danger p-2">Failed to poll deployment status.</div>');
        });
    }

    setTimeout(poll, POLL_INTERVAL); 
}

/* -------------------------------------
   INFRA SERVICES FUNCTIONALITY
   ------------------------------------- */

function loadInfraSnapshot() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    showLoader("infraLoader");
    
    // Initial loading state
    if (!infraIntervalId) {
         $("#infraTable tbody").html('<tr><td colspan="4" class="text-center text-muted">Loading infrastructure health data...</td></tr>');
    }

    $.get(`/api/infraservices?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("infraLoader");
        
        let html = '<tbody>';
        
        if (data.length === 0 || (data.length === 1 && data[0].status === 'ERROR')) {
            html += `<tr><td colspan="4" class="text-center text-danger">${data[0]?.message || "Error fetching infrastructure data or cluster/namespace invalid."}</td></tr>`;
        } else {
            data.forEach(item => {
                let statusClass = 'text-warning';
                let icon = '<i class="bi bi-patch-question"></i>';

                if (item.status === 'HEALTHY') {
                    statusClass = 'text-success';
                    icon = '<i class="bi bi-check-circle-fill"></i>';
                } else if (item.status === 'UNHEALTHY' || item.status === 'ERROR' || item.status === 'NOT FOUND') {
                    statusClass = 'text-danger';
                    icon = '<i class="bi bi-x-octagon"></i>';
                }
                
                html += `<tr class="${item.status === 'UNHEALTHY' || item.status === 'ERROR' ? 'table-danger' : ''}">
                    <td>${item.name}</td>
                    <td><span class="font-monospace small">${item.host}</span></td>
                    <td class="${statusClass} fw-bold">${icon} ${item.status}</td>
                    <td>${item.message}</td>
                </tr>`;
            });
        }
        
        html += `</tbody>`;
        $("#infraTable tbody").html(html);

        if (infraIntervalId) {
             $("#refreshInfraBtn").html('<i class="bi bi-stop-circle"></i> Stop Auto-Refresh');
        } else {
             $("#refreshInfraBtn").html('<i class="bi bi-arrow-repeat"></i> Refresh Data');
        }

    })
    .fail(function() {
        hideLoader("infraLoader");
        $("#infraTable tbody").html(`<tr><td colspan="4" class="text-center text-danger">Failed to fetch infrastructure data from the server.</td></tr>`);
        stopInfraInterval(); 
        $("#infraAutoRefreshCheck").prop('checked', false);
    });
}

function loadInfra(is_initial_load) {
    stopInfraInterval();
    loadInfraSnapshot();
    
    if (is_initial_load && $("#infraAutoRefreshCheck").prop('checked')) {
        infraIntervalId = setInterval(loadInfraSnapshot, INFRA_REFRESH_INTERVAL); 
    }
}


/* -------------------------------------
   RESTART PODS FUNCTIONALITY
   ------------------------------------- */

function loadRestartPods() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) return;

    showLoader("restartLoader");
    $("#restartPodsTable").html(`<thead><tr><th>Pod Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>Node</th><th>Action</th></tr></thead><tbody><tr><td colspan="6" class="text-center text-muted">Loading Pods for Restart...</td></tr></tbody>`);
    $("#restartMessage").empty();

    $.get(`/api/pods?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("restartLoader");
        let bodyHtml = '';
        data.forEach(p => {
            let statusClass = '';
            if (p.status === 'Running' && (p.raw_restarts === undefined || p.raw_restarts.every(r => r === 0))) {
                statusClass = 'text-success';
            } else if (p.status === 'Pending' || p.status === 'CrashLoopBackOff' || p.restarts > 0) {
                statusClass = 'text-danger';
            } else {
                statusClass = 'text-warning';
            }
            bodyHtml += `<tr>
                <td>${p.name}</td>
                <td class="${statusClass} fw-bold">${p.status}</td>
                <td>${p.ready}</td>
                <td class="${p.restarts > 0 ? 'text-danger fw-bold' : ''}">${p.restarts}</td>
                <td>${p.node || 'N/A'}</td>
                <td>
                    <button class="btn btn-sm btn-danger restart-btn" 
                            data-pod-name="${p.name}" 
                            data-cluster-id="${cid}" 
                            data-namespace="${ns}"
                            title="Delete and restart this pod.">
                        Restart
                    </button>
                </td>
            </tr>`;
        });
        
        if (data.length === 0) {
             bodyHtml = '<tr><td colspan="6" class="text-center text-muted">No pods found in this namespace.</td></tr>';
        }

        $("#restartPodsTable").html(`
            <thead><tr><th>Pod Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>Node</th><th>Action</th></tr></thead>
            <tbody>${bodyHtml}</tbody>`);
        
        $(".restart-btn").off('click').on('click', function() {
            const podName = $(this).data('pod-name');
            const clusterId = $(this).data('cluster-id');
            const namespace = $(this).data('namespace');
            handlePodRestart(clusterId, namespace, podName, $(this));
        });

        filterTableBySearch('#restartPodsTable', $('#restartSearchInput')); 
    }).fail(() => {
        hideLoader("restartLoader");
        $("#restartPodsTable").html(`<thead><tr><th>Pod Name</th><th>Status</th><th>Ready</th><th>Restarts</th><th>Node</th><th>Action</th></tr></thead><tbody><tr><td colspan="6" class="text-center text-danger">Error fetching pods for restart.</td></tr></tbody>`);
    });
}

function handlePodRestart(cid, ns, podName, button) {
    if (!confirm(`Are you sure you want to delete and restart the pod '${podName}'?`)) {
        return;
    }

    button.prop('disabled', true).html('<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Deleting...');
    $("#restartMessage").empty();

    $.ajax({
        url: '/api/restartpod',
        type: 'DELETE',
        contentType: 'application/json',
        data: JSON.stringify({
            cluster: cid,
            namespace: ns,
            pod_name: podName
        }),
        success: function(response) {
            $("#restartMessage").html(`<div class="alert alert-success p-2">${response.message}</div>`);
            button.closest('tr').remove();
            // After successful action, reload history
            loadHistory(); 
        },
        error: function(jqXHR) {
            const error = jqXHR.responseJSON ? jqXHR.responseJSON.message : 'Unknown error during restart.';
            $("#restartMessage").html(`<div class="alert alert-danger p-2">Restart failed: ${error}</div>`);
            button.prop('disabled', false).html('Restart');
        }
    });
}


/* -------------------------------------
   CM/SECRETS MAPPING & EDITING FUNCTIONALITY
   ------------------------------------- */

function loadResourceList() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    let resourceType = $("#resourceTypeSelect").val();
    const resourceSearchInput = $("#resourceSearchInput");
    const fetchMappingBtn = $("#fetchMappingBtn");
    const viewEditResourceBtn = $("#viewEditResourceBtn");
    
    SELECTED_RESOURCE_NAME = "";
    SELECTED_RESOURCE_TYPE = resourceType;
    resourceSearchInput.val("");
    fetchMappingBtn.prop('disabled', true);
    viewEditResourceBtn.prop('disabled', true);
    $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-muted">Loading resources...</td></tr>');
    
    if (!cid || !ns) {
        $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-muted">Select Cluster and Namespace to view data.</td></tr>');
        return;
    }

    showLoader("mappingLoader");
    
    $.get(`/api/resources-list?cluster=${cid}&namespace=${ns}&type=${resourceType}`, function (data) {
        hideLoader("mappingLoader");
        ALL_RESOURCES = data;
        renderResourceFilterList(ALL_RESOURCES);
        $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-muted">Search or select a resource name to view mappings.</td></tr>');
    })
    .fail(function() {
        hideLoader("mappingLoader");
        ALL_RESOURCES = [];
        $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-danger">Error fetching resource list.</td></tr>');
    });
}

function renderResourceFilterList(resourceNames) {
    const list = $("#resourceFilterList");
    list.empty();
    if (resourceNames.length === 0) {
        list.html('<div class="list-group-item text-muted small">No resources found.</div>');
        return;
    }
    resourceNames.forEach(name => {
        list.append(`<a href="#" class="list-group-item list-group-item-action py-2 resource-filter-item" data-resource-name="${name}">${name}</a>`);
    });
}

function fetchMappingSnapshot() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    
    if (!cid || !ns || !SELECTED_RESOURCE_NAME) return;

    $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-muted">Fetching deployment mappings...</td></tr>');
    showLoader("mappingLoader");
    
    const url = `/api/cm-secrets-mapping?cluster=${cid}&namespace=${ns}&type=${SELECTED_RESOURCE_TYPE}&name=${SELECTED_RESOURCE_NAME}`;
    
    $.get(url, function(data) {
        hideLoader("mappingLoader");
        
        let deployments = data;
        let html = '';
        
        if (deployments.error) {
            html = `<tr><td colspan="3" class="text-center text-danger">${deployments.error}</td></tr>`;
        } else if (deployments.length === 0) {
            html = `<tr><td colspan="3" class="text-center text-info">No deployments found consuming <b>${SELECTED_RESOURCE_NAME}</b>.</td></tr>`;
        } else {
            html = `<tr>
                <td><b>${SELECTED_RESOURCE_NAME}</b></td>
                <td>${SELECTED_RESOURCE_TYPE === 'cm' ? 'ConfigMap' : 'Secret'}</td>
                <td>
                    <ul class="list-unstyled mb-0 small">
                        ${deployments.map(d => `<li><i class="bi bi-box-seam-fill me-1 text-primary"></i> ${d}</li>`).join('')}
                    </ul>
                </td>
            </tr>`;
        }
        $("#mappingTableBody").html(html);
    })
    .fail(function() {
        hideLoader("mappingLoader");
        $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-danger">Failed to fetch resource mappings.</td></tr>');
    });
}

function loadResourceContentAndShowModal() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    
    if (!cid || !ns || !SELECTED_RESOURCE_NAME) return;

    $("#modalResourceName").text(SELECTED_RESOURCE_NAME);
    $("#modalResourceType").text(SELECTED_RESOURCE_TYPE === 'cm' ? 'ConfigMap' : 'Secret');
    $("#resourceDataContainer").html('<div class="text-center text-muted"><span class="spinner-border spinner-border-sm" role="status"></span> Loading content...</div>');
    $("#modalMessage").addClass('d-none').removeClass('alert-success alert-danger').empty();
    $("#saveResourceBtn").prop('disabled', false);

    const url = `/api/resource/content?cluster=${cid}&namespace=${ns}&type=${SELECTED_RESOURCE_TYPE}&name=${SELECTED_RESOURCE_NAME}`;

    $.get(url, function(data) {
        EDIT_RESOURCE_DATA = data;
        let html = '';
        if (Object.keys(data).length === 0) {
            html = '<div class="alert alert-warning">Resource is empty. Add a new key.</div>';
        } else {
            for (const key in data) {
                html += `
                    <div class="row mb-2 key-value-pair">
                        <div class="col-4">
                            <input type="text" class="form-control form-control-sm resource-key" value="${key}" disabled>
                        </div>
                        <div class="col-7">
                            <textarea rows="1" class="form-control form-control-sm resource-value">${data[key]}</textarea>
                        </div>
                        <div class="col-1 text-end">
                            <button type="button" class="btn btn-sm btn-outline-danger remove-pair-btn" title="Remove Key"><i class="bi bi-x"></i></button>
                        </div>
                    </div>`;
            }
        }
        html += `<div class="mt-3"><button type="button" class="btn btn-outline-success btn-sm" id="addKeyPairBtn"><i class="bi bi-plus"></i> Add Key/Value</button></div>`;
        
        $("#resourceDataContainer").html(html);
        $('#resourceEditorModal').modal('show');
    })
    .fail(function() {
        $("#resourceDataContainer").html('<div class="text-center text-danger">Failed to load resource content.</div>');
    });
}

function handleAddKeyPair() {
    const newPairHtml = `
        <div class="row mb-2 key-value-pair">
            <div class="col-4">
                <input type="text" class="form-control form-control-sm resource-key" placeholder="New Key">
            </div>
            <div class="col-7">
                <textarea rows="1" class="form-control form-control-sm resource-value" placeholder="Value"></textarea>
            </div>
            <div class="col-1 text-end">
                <button type="button" class="btn btn-sm btn-outline-danger remove-pair-btn" title="Remove Key"><i class="bi bi-x"></i></button>
            </div>
        </div>`;
    $("#addKeyPairBtn").closest('div').before(newPairHtml);
    // Auto-expand textarea
    $('.resource-value').off('input').on('input', function() {
        this.style.height = 'auto';
        this.style.height = (this.scrollHeight) + 'px';
    });
}

function handleUpdateResource() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    const saveBtn = $("#saveResourceBtn");

    let new_data = {};
    let hasError = false;

    // Collect data from the form
    $("#resourceDataContainer").find('.key-value-pair').each(function() {
        const key = $(this).find('.resource-key').val().trim();
        const value = $(this).find('.resource-value').val(); 

        if (key === '') {
            $("#modalMessage").text('Error: Key cannot be empty.').removeClass('d-none alert-success').addClass('alert-danger');
            hasError = true;
            return false; // Exit .each loop
        }
        if (new_data.hasOwnProperty(key)) {
            $("#modalMessage").text(`Error: Duplicate key '${key}' found.`).removeClass('d-none alert-success').addClass('alert-danger');
            hasError = true;
            return false; // Exit .each loop
        }

        new_data[key] = value;
    });

    if (hasError) return;

    saveBtn.prop('disabled', true).html('<span class="spinner-border spinner-border-sm" role="status"></span> Saving...');
    $("#modalMessage").addClass('d-none').removeClass('alert-danger').empty();

    $.ajax({
        url: '/api/resource/update',
        type: 'PUT',
        contentType: 'application/json',
        data: JSON.stringify({
            cluster: cid,
            namespace: ns,
            resource_type: SELECTED_RESOURCE_TYPE,
            resource_name: SELECTED_RESOURCE_NAME,
            new_data: new_data
        }),
        success: function(response) {
            $("#modalMessage").text(response.message).removeClass('d-none alert-danger').addClass('alert-success');
            saveBtn.prop('disabled', false).html('<i class="bi bi-save"></i> Save Changes');
            // Refresh history log
            loadHistory();
        },
        error: function(jqXHR) {
            const error = jqXHR.responseJSON ? jqXHR.responseJSON.message : 'Unknown error during update.';
            $("#modalMessage").html(`Update failed: ${error}`).removeClass('d-none alert-success').addClass('alert-danger');
            saveBtn.prop('disabled', false).html('<i class="bi bi-save"></i> Save Changes');
        }
    });
}

/* -------------------------------------
   HISTORY TAB FUNCTIONALITY
   ------------------------------------- */

function loadHistory() {
    let cid = $("#clusterSelect").val();
    let ns = $("#namespaceSelect").val();
    if (!cid || !ns) {
        $("#historyTableBody").html('<tr><td colspan="4" class="text-center text-muted">Select Cluster and Namespace to view history.</td></tr>');
        return;
    }

    showLoader("historyLoader");
    $("#historyTableBody").html('<tr><td colspan="4" class="text-center text-muted">Loading history...</td></tr>');

    $.get(`/api/history?cluster=${cid}&namespace=${ns}`, function(data) {
        hideLoader("historyLoader");
        let bodyHtml = '';
        
        if (data.length === 0) {
             bodyHtml = '<tr><td colspan="4" class="text-center text-info">No operational history found in the current session.</td></tr>';
        } else {
            data.forEach(item => {
                let actionClass = '';
                if (item.action === 'RESTART_POD') actionClass = 'badge bg-danger';
                else if (item.action === 'SCALE') actionClass = 'badge bg-warning text-dark';
                else if (item.action.startsWith('UPDATE_')) actionClass = 'badge bg-primary';

                bodyHtml += `<tr>
                    <td>${item.time_display}</td>
                    <td><span class="${actionClass} fw-bold">${item.action}</span></td>
                    <td><span class="font-monospace small">${item.resource}</span></td>
                    <td>${item.details}</td>
                </tr>`;
            });
        }

        $("#historyTableBody").html(bodyHtml);
    }).fail(() => {
        hideLoader("historyLoader");
        $("#historyTableBody").html('<tr><td colspan="4" class="text-center text-danger">Error fetching history.</td></tr>');
    });
}


/* -------------------------------------
   MAIN TAB CHANGE HANDLER
   ------------------------------------- */

function mainTabChangeHandler(event) {
    const activeTabId = $(event.target).attr('id');
    const isInitialLoad = !event.relatedTarget; 
    
    stopLogInterval(); 
    stopInfraInterval();
    
    const cid = $("#clusterSelect").val();
    const ns = $("#namespaceSelect").val();

    if (!cid || !ns) return;

    switch(activeTabId) {
        case 'logs-tab':
            break;
        case 'pods-tab':
            loadPods();
            break;
        case 'unhealthy-tab':
            loadUnhealthyPods();
            break;
        case 'images-tab':
            loadImageIDs();
            break;
        case 'scaling-tab':
            loadReplicasScaling();
            break;
        case 'infra-tab':
            loadInfra(isInitialLoad); 
            break;
        case 'restart-tab':
            loadRestartPods();
            break;
        case 'cm-secrets-tab':
            loadResourceList(); 
            break;
        case 'history-tab':
            loadHistory();
            break;
    }
}


/* -------------------------------------
   EVENT HANDLERS 
   ------------------------------------- */

$('#mainTabs button').on('shown.bs.tab', mainTabChangeHandler);


/* LOAD NAMESPACES WHEN CLUSTER SELECTED */
$("#clusterSelect").change(function () {
    let cid = $(this).val();
    stopLogInterval();
    stopInfraInterval();
    $("#namespaceSelect").html("<option>Loading...</option>");
    
    if (!cid) {
        $("#namespaceSelect").html("<option value=''>Choose Namespace...</option>");
        return;
    }

    $.get("/api/namespaces?cluster=" + cid, function (data) {
        let html = "<option value=''>Choose Namespace...</option>";
        data.forEach(n => html += `<option>${n}</option>`);
        $("#namespaceSelect").html(html);
        
        SELECTED_APP_LABEL = "";
        $("#appSearchInput").val("").attr('placeholder', '1. Search/Select Deployment');
        $("#appFilterList").empty();
        $("#fetchLogsBtn").prop('disabled', true);
        $("#logsOutput").text("Select Cluster, Namespace, and Deployment to fetch logs.");
        $("#mappingTableBody").html('<tr><td colspan="3" class="text-center text-muted">Select Cluster and Namespace to view data.</td></tr>');
        $("#viewEditResourceBtn").prop('disabled', true);
        $("#historyTableBody").html('<tr><td colspan="4" class="text-center text-muted">Select Cluster and Namespace to view history.</td></tr>');
    });
});

/* APP LABEL SEARCH/SELECT HANDLERS */
function renderAppFilterList(labels) {
    const list = $("#appFilterList");
    list.empty();
    if (labels.length === 0) {
        list.html('<div class="list-group-item text-muted small">No deployments match your search.</div>');
        return;
    }
    labels.forEach(label => {
        list.append(`<a href="#" class="list-group-item list-group-item-action py-2 app-filter-item" data-app-name="${label}">${label}</a>`);
    });
}

$("#appSearchInput").on('keyup', function() {
    const searchTerm = $(this).val().toLowerCase();
    const filteredLabels = ALL_APP_LABELS.filter(label => label.toLowerCase().includes(searchTerm));
    renderAppFilterList(filteredLabels);
});

$("#appFilterList").on('click', '.app-filter-item', function(e) {
    e.preventDefault(); 
    const selectedApp = $(this).data('app-name');
    $("#appSearchInput").val(selectedApp); 
    $(this).closest('.dropdown').find('.dropdown-toggle').dropdown('hide');
    SELECTED_APP_LABEL = selectedApp; 
    $("#fetchLogsBtn").prop('disabled', false);
    stopLogInterval(); 
});


/* NAMESPACE CHANGE HANDLER */
$("#namespaceSelect").change(function () {
    let cid = $("#clusterSelect").val();
    let ns = $(this).val();

    stopLogInterval();
    stopInfraInterval();
    
    SELECTED_APP_LABEL = "";
    $("#appSearchInput").val("").attr('placeholder', 'Loading Deployments...');
    $("#appFilterList").empty();
    $("#fetchLogsBtn").prop('disabled', true);
    $("#logsOutput").text("Select Cluster, Namespace, and Deployment to fetch logs.");
    $("#viewEditResourceBtn").prop('disabled', true);
    
    if (cid && ns) {
        $.get(`/api/applabels?cluster=${cid}&namespace=${ns}`, function (data) {
            ALL_APP_LABELS = data;
            renderAppFilterList(ALL_APP_LABELS);
            $("#appSearchInput").attr('placeholder', 'Search or Select Deployment...');
        }).fail(() => {
            ALL_APP_LABELS = [];
            $("#appFilterList").html('<div class="list-group-item text-danger small">Error loading deployments.</div>');
            $("#appSearchInput").attr('placeholder', 'Error loading deployments');
        });

        const activeTabId = $('#mainTabs button.active').attr('id');
        mainTabChangeHandler({target: {id: activeTabId}});

    } else {
        loadPods(); loadUnhealthyPods(); loadImageIDs(); loadReplicasScaling(); loadRestartPods(); 
        $("#infraTable tbody").html('<tr><td colspan="4" class="text-center text-muted">Select Cluster and Namespace to view data.</td></tr>');
    }
});


// LOGS Tab: Fetch Logs Button
$("#fetchLogsBtn").click(function() {
    if (logIntervalId) {
        stopLogInterval();
    } else {
        fetchLogsSnapshot(); 
        logIntervalId = setInterval(fetchLogsSnapshot, POLL_INTERVAL);
    }
});

// IMAGES Tab: Container filter and search input
$("#containerSelect").change(filterAndDisplayImageIDs);
$("#imageSearchInput").on('keyup', filterAndDisplayImageIDs);

// SCALING Tab: Refresh Button
$("#refreshScalingBtn").click(loadReplicasScaling);

// SCALING Tab: Search Input
$("#scalingSearchInput").on('keyup', function() {
    filterTableBySearch('#scalingTable', this);
});

// RESTART Pods Tab: Search Input
$("#restartSearchInput").on('keyup', function() {
    filterTableBySearch('#restartPodsTable', this);
});

// PODS Tab: Search Input
$("#podSearchInput").on('keyup', function() {
    filterTableBySearch('#podsTable', this);
});

// UNHEALTHY Pods Tab: Search Input
$("#unhealthySearchInput").on('keyup', function() {
    filterTableBySearch('#unhealthyTable', this);
});

// INFRA Tab: Auto-Refresh Checkbox
$("#infraAutoRefreshCheck").change(function() {
    if ($(this).prop('checked')) {
        loadInfra(true); 
    } else {
        stopInfraInterval();
    }
});

// INFRA Tab: Manual Refresh Button
$("#refreshInfraBtn").click(function() {
    loadInfra(false); 
});


/* CM/SECRETS TAB HANDLERS */
$("#resourceTypeSelect").change(function() {
    loadResourceList();
});

$("#resourceSearchInput").on('keyup', function() {
    const searchTerm = $(this).val().toLowerCase();
    const filteredResources = ALL_RESOURCES.filter(name => name.toLowerCase().includes(searchTerm));
    renderResourceFilterList(filteredResources);
});

$("#resourceFilterList").on('click', '.resource-filter-item', function(e) {
    e.preventDefault();
    const selectedResource = $(this).data('resource-name');
    
    $("#resourceSearchInput").val(selectedResource); 
    $(this).closest('.dropdown').find('.dropdown-toggle').dropdown('hide');
    
    SELECTED_RESOURCE_NAME = selectedResource; 
    $("#fetchMappingBtn").prop('disabled', false);
    $("#viewEditResourceBtn").prop('disabled', false); 
});

$("#fetchMappingBtn").click(function() {
    fetchMappingSnapshot();
});

$("#viewEditResourceBtn").click(function() {
    loadResourceContentAndShowModal();
});

// Modal Handlers
$(document).on('click', '#addKeyPairBtn', handleAddKeyPair);
$(document).on('click', '.remove-pair-btn', function() {
    $(this).closest('.key-value-pair').remove();
});
$("#saveResourceBtn").click(handleUpdateResource);

// Auto-expand textarea in modal on input
$('#resourceEditorModal').on('shown.bs.modal', function () {
    $('.resource-value').off('input').on('input', function() {
        this.style.height = 'auto';
        this.style.height = (this.scrollHeight) + 'px';
    }).trigger('input'); // Trigger initial check
});

// Clear message on modal close
$('#resourceEditorModal').on('hidden.bs.modal', function () {
    $("#modalMessage").addClass('d-none').removeClass('alert-success alert-danger').empty();
});
