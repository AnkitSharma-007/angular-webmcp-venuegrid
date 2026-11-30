import { mergeApplicationConfig } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { prepareWebMcpRuntime } from './app/core/webmcp/polyfill-bootstrap';
import { WEBMCP_RUNTIME } from './app/core/webmcp/webmcp-runtime';

try {
  // The polyfill and the registry tap must be in place before Angular declares its first tool.
  const runtime = await prepareWebMcpRuntime();
  await bootstrapApplication(
    App,
    mergeApplicationConfig(appConfig, {
      providers: [{ provide: WEBMCP_RUNTIME, useValue: runtime }],
    }),
  );
} catch (error) {
  console.error(error);
}
