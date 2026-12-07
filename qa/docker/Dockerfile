ARG QA_BASE_IMAGE
FROM ${QA_BASE_IMAGE}
HEALTHCHECK NONE
ENTRYPOINT ["node", "/opt/stoplight-qa/browser.mjs"]
ARG QA_OWNER
LABEL org.stoplight.qa.d4=${QA_OWNER}
COPY --chown=node:node browser.mjs fixture.mjs /opt/stoplight-qa/
