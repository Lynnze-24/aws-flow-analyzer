import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { realApp } from './app.ts';
import { read } from './http.ts';
import { route } from './router.ts';

const app = realApp();
export const handler = (event: APIGatewayProxyEventV2) => route(app, read(event));
