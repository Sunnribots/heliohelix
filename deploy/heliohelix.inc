location = /heliohelix { return 308 /heliohelix/; }

location = /heliohelix/delingha.json {
    auth_request /_heliohelix_field_access;
    alias /opt/heliohelix/current/private/delingha.json;
    default_type application/json;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "private, no-store" always;
    add_header X-Content-Type-Options nosniff always;
}

location = /heliohelix/delingha-aisle.json {
    auth_request /_heliohelix_field_access;
    alias /opt/heliohelix/current/private/delingha-aisle.json;
    default_type application/json;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "private, no-store" always;
    add_header X-Content-Type-Options nosniff always;
}

location = /heliohelix/delingha-50mw.json {
    auth_request /_heliohelix_field50_access;
    alias /opt/heliohelix/current/private/delingha-50mw.json;
    default_type application/json;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "private, no-store" always;
    add_header X-Content-Type-Options nosniff always;
}

location = /heliohelix/delingha-multi.json {
    auth_request /_heliohelix_field50_access;
    alias /opt/heliohelix/current/private/delingha-multi.json;
    default_type application/json;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "private, no-store" always;
    add_header X-Content-Type-Options nosniff always;
}

location = /heliohelix/fleet-fields {
    auth_request /_heliohelix_workspace_session;
    limit_except GET { deny all; }
    proxy_pass http://unix:/run/heliohelix-fleet/api.sock:/fleet-fields;
    proxy_set_header Cookie "mfososs_session=$cookie_mfososs_session";
    proxy_set_header Authorization "";
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header X-Content-Type-Options nosniff always;
}

location = /heliohelix/single-scene {
    auth_request /_heliohelix_workspace_session;
    limit_except GET { deny all; }
    proxy_pass http://unix:/run/heliohelix-fleet/api.sock:/single-scene;
    proxy_set_header Cookie "mfososs_session=$cookie_mfososs_session";
    proxy_set_header Authorization "";
    proxy_read_timeout 210s;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy same-origin always;
}

location = /heliohelix/fleet-run {
    auth_request /_heliohelix_workspace_session;
    limit_except POST { deny all; }
    client_max_body_size 128k;
    proxy_pass http://unix:/run/heliohelix-fleet/api.sock:/fleet-run;
    proxy_set_header Cookie "mfososs_session=$cookie_mfososs_session";
    proxy_set_header Authorization "";
    proxy_read_timeout 210s;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy same-origin always;
}

location ^~ /heliohelix/ {
    auth_request /_heliohelix_workspace_session;
    error_page 401 =401 /_heliohelix_signin;
    alias /opt/heliohelix/current/web/;
    index index.html;
    types {
        text/html html; text/css css; text/javascript js mjs;
        application/wasm wasm; font/woff2 woff2; text/plain txt; image/svg+xml svg;
    }
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "private, no-store" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy same-origin always;
}
location = /_heliohelix_signin {
    internal;
    alias /opt/heliohelix/current/web/signin.html;
    default_type text/html;
    charset utf-8;
    add_header X-HelioHelix-Version "@REVISION@" always;
    add_header Cache-Control "no-store" always;
}
location = /_heliohelix_workspace_session {
    internal;
    proxy_pass http://127.0.0.1:3122/api/auth/me;
    proxy_method GET;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host 127.0.0.1:3122;
    proxy_set_header Cookie $http_cookie;
}
location = /_heliohelix_field_access {
    internal;
    proxy_pass http://127.0.0.1:3122/field-editor/api/project-roads?project_id=project-01&site=project-01-site-3;
    proxy_method GET;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host 127.0.0.1:3122;
    proxy_set_header Cookie $http_cookie;
    proxy_read_timeout 185s;
}
location = /_heliohelix_field50_access {
    internal;
    proxy_pass http://127.0.0.1:3122/field-editor/api/project-roads?project_id=project-01&site=project-01-site-1;
    proxy_method GET;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host 127.0.0.1:3122;
    proxy_set_header Cookie $http_cookie;
    proxy_read_timeout 185s;
}
