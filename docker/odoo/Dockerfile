FROM odoo:20.0@sha256:d6055b1c76fab523e9e441c8ce89d8392c634a18f28f604ad4b4d89c9dcff11b
USER root
COPY requirements.txt /tmp/koala-requirements.txt
RUN pip install --require-hashes --no-deps --no-cache-dir --break-system-packages -r /tmp/koala-requirements.txt \
 && rm /tmp/koala-requirements.txt \
 && python3 -c 'import jwt'
COPY koala_oidc /mnt/koala-addons/koala_oidc
COPY --chmod=0755 koala-sign-in-setup /usr/local/bin/koala-sign-in-setup
COPY --chmod=0755 koala-account /usr/local/bin/koala-account
RUN sed -i 's|^addons_path = /mnt/extra-addons$|addons_path = /mnt/extra-addons,/mnt/koala-addons|' /etc/odoo/odoo.conf \
 && grep -qx 'addons_path = /mnt/extra-addons,/mnt/koala-addons' /etc/odoo/odoo.conf
USER odoo
