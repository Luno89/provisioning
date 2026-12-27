FROM nextcloud:35.0.3-apache@sha256:8b59ac6b521409e84ae084429f1cc9e4b381aa39d836ac38f7a03e9fb913fd9f
ADD --checksum=sha256:6f13fa0477144a6812d8648626c64cee91807d1d0b60ca41424543086b9e2775 https://github.com/nextcloud-releases/user_oidc/releases/download/v8.13.0/user_oidc-v8.13.0.tar.gz /tmp/user_oidc.tar.gz
RUN mkdir -p /usr/src/koala \
 && tar -xzf /tmp/user_oidc.tar.gz -C /usr/src/koala \
 && rm /tmp/user_oidc.tar.gz \
 && test -f /usr/src/koala/user_oidc/appinfo/info.xml \
 && grep -q '<version>8.13.0</version>' /usr/src/koala/user_oidc/appinfo/info.xml \
 && echo 6f13fa0477144a6812d8648626c64cee91807d1d0b60ca41424543086b9e2775 > /usr/src/koala/user_oidc.sha256
