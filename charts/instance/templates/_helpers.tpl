{{- define "instance.name" -}}{{ .Release.Name }}{{- end -}}

{{- define "instance.labels" -}}
app.kubernetes.io/part-of: nowrinkles-instance
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "instance.selector" -}}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "instance.secret" -}}
{{- $existing := lookup "v1" "Secret" .root.Release.Namespace (printf "%s-keys" .root.Release.Name) -}}
{{- if and $existing (index $existing.data .key) -}}
{{ index $existing.data .key }}
{{- else -}}
{{ randAlphaNum .length | b64enc }}
{{- end -}}
{{- end -}}

{{- define "instance.clientKey" -}}
{{- $existing := lookup "v1" "Secret" .Release.Namespace (printf "%s-keys" .Release.Name) -}}
{{- if and $existing (index $existing.data "INSTANCE_CLIENT_KEY") -}}
{{ index $existing.data "INSTANCE_CLIENT_KEY" }}
{{- else -}}
{{ genPrivateKey "ed25519" | b64enc }}
{{- end -}}
{{- end -}}

{{- define "instance.image" -}}{{ .Values.image.repository }}:{{ .Values.image.tag }}{{ with .Values.image.digest }}@{{ . }}{{ end }}{{- end -}}

{{- define "instance.resources" -}}
{{- $declared := index (.root.Values.resources | default dict) .component | default dict }}
{{- if not (dig "requests" "memory" "" $declared) }}{{ fail (printf "resources.%s names no memory request: every container Koala runs says how much memory it needs" .component) }}{{ end }}
resources: {{- toYaml $declared | nindent 2 }}
{{- end -}}


{{- define "instance.temporalKeys" -}}
name: temporal-keys
image: {{ .Values.temporal.keysImage }}
command: [httpd, -f, -p, "7280", -h, /srv]
{{- include "instance.resources" (dict "root" . "component" "temporalKeys") }}
volumeMounts:
  - name: temporal-keys
    mountPath: /srv/.well-known
    readOnly: true
{{- end -}}

{{- define "instance.setupWaits" -}}
{{- $ := .root }}
{{- $name := include "instance.name" $ }}
{{- $step := .step }}
{{- $after := .after }}
- name: waits
  image: {{ include "instance.image" $ }}
  imagePullPolicy: {{ $.Values.image.pullPolicy }}
  args: ["setup-waits"]
  {{- include "instance.resources" (dict "root" $ "component" "setupWaits") | nindent 2 }}
  envFrom:
    - configMapRef:
        name: {{ $name }}-env
    - secretRef:
        name: {{ $name }}-keys
    - secretRef:
        name: {{ $name }}-instance
  env:
    - name: POD_NAMESPACE
      valueFrom:
        fieldRef:
          fieldPath: metadata.namespace
    - name: SETUP_STEP
      value: {{ $step | quote }}
    - name: SETUP_AFTER
      value: {{ join " " $after | quote }}
    - name: MONGO_ROOT_PASSWORD
      valueFrom:
        secretKeyRef:
          name: {{ $name }}-keys
          key: MONGO_ROOT_PASSWORD
    - name: MONGO_URI
      value: mongodb://admin:$(MONGO_ROOT_PASSWORD)@{{ $name }}-mongo:27017/provisioning?authSource=admin
  {{- if $.Values.dev.source }}
  volumeMounts:
    - name: source
      mountPath: /app
      readOnly: true
  {{- end }}
{{- end -}}

{{- define "instance.setupSteps" -}}{{ list "seed" "temporal-setup" | toJson }}{{- end -}}

{{- define "instance.setupJobs" -}}
{{- $jobs := list }}
{{- range $step := include "instance.setupSteps" . | fromJsonArray }}
{{- $jobs = append $jobs (printf "%s-%s-%d" (include "instance.name" $) $step (int $.Release.Revision)) }}
{{- end }}
{{- $jobs | toJson }}
{{- end -}}
