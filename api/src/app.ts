/* What the API works with. The real ones are made here; the tests and the local site bring their own. */
import { AdminDeleteUserCommand, AdminInitiateAuthCommand, CognitoIdentityProviderClient, ConfirmForgotPasswordCommand, ConfirmSignUpCommand, ForgotPasswordCommand, ResendConfirmationCodeCommand, SignUpCommand } from '@aws-sdk/client-cognito-identity-provider';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetParametersCommand, SSMClient } from '@aws-sdk/client-ssm';
import { Problem } from './http.ts';
import { bucket, dynamo, type Files, type Table } from './store.ts';

export interface GitHubApp {
  appId: number;
  slug: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  privateKey: string;
}
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}
export interface Secrets {
  github?: GitHubApp;
  google?: GoogleClient;
}

/** One push to draw. */
export interface Job {
  project: string;
  chart: string;
  repo: { id: number; name: string; private: boolean };
  sha: string;
  installation?: number;
}

/** Email and password accounts. The passwords stay with Amazon Cognito. */
export interface Passwords {
  signUp(email: string, password: string): Promise<{ confirm: boolean }>;
  confirm(email: string, code: string): Promise<void>;
  resend(email: string): Promise<void>;
  /** the number that identifies the account */
  signIn(email: string, password: string): Promise<string>;
  forgot(email: string): Promise<void>;
  reset(email: string, code: string, password: string): Promise<void>;
  remove(email: string): Promise<void>;
}

export interface App {
  /** https://flow.astrids.dev */
  site: string;
  /** what CloudFront adds to a request, so that nobody can go around it */
  originKey?: string;
  /** the repository of the project on the front page */
  showcase: string;
  table: Table;
  files: Files;
  passwords: Passwords;
  secrets(): Promise<Secrets>;
  draw(job: Job): Promise<void>;
  fetch: typeof fetch;
}

const WAIT = 'Please wait a few minutes, then try again.';

function cognito(pool: string, client: string): Passwords {
  const idp = new CognitoIdentityProviderClient({});
  const MESSAGES: Record<string, [number, string, string?]> = {
    UsernameExistsException: [409, 'This email address has an account already. Sign in instead.'],
    InvalidPasswordException: [400, 'Please use a password with at least 10 characters.'],
    InvalidParameterException: [400, 'Please check the email address and the password.'],
    CodeMismatchException: [400, 'That code is not right. Please check it.'],
    ExpiredCodeException: [400, 'That code is no longer valid. Ask for a new one.'],
    NotAuthorizedException: [401, 'The email address or the password is not right.'],
    UserNotFoundException: [401, 'The email address or the password is not right.'],
    UserNotConfirmedException: [403, 'Confirm your email address first.', 'confirm'],
    PasswordResetRequiredException: [403, 'Please set a new password first.'],
    LimitExceededException: [429, `Too many emails. ${WAIT}`],
    TooManyRequestsException: [429, `Too many tries. ${WAIT}`],
    TooManyFailedAttemptsException: [429, `Too many tries. ${WAIT}`],
    CodeDeliveryFailureException: [502, 'The email could not be sent. Please check the address.'],
  };
  const run = async <T>(work: Promise<T>) => {
    try {
      return await work;
    } catch (error) {
      const known = MESSAGES[(error as Error).name];
      if (known) throw new Problem(...known);
      throw error;
    }
  };
  return {
    signUp: async (Username, Password) => ({ confirm: !(await run(idp.send(new SignUpCommand({ ClientId: client, Username, Password, UserAttributes: [{ Name: 'email', Value: Username }] })))).UserConfirmed }),
    confirm: async (Username, ConfirmationCode) => void (await run(idp.send(new ConfirmSignUpCommand({ ClientId: client, Username, ConfirmationCode })))),
    resend: async (Username) => void (await run(idp.send(new ResendConfirmationCodeCommand({ ClientId: client, Username })))),
    async signIn(USERNAME, PASSWORD) {
      const { AuthenticationResult } = await run(idp.send(new AdminInitiateAuthCommand({ UserPoolId: pool, ClientId: client, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', AuthParameters: { USERNAME, PASSWORD } })));
      if (!AuthenticationResult?.IdToken) throw new Problem(401, 'This account can not sign in with a password.');
      // straight from Cognito over TLS, so the signature says nothing new
      const claims = JSON.parse(Buffer.from(AuthenticationResult.IdToken.split('.')[1], 'base64url').toString());
      if (claims.email_verified !== true) throw new Problem(403, 'Confirm your email address first.', 'confirm');
      return claims.sub;
    },
    forgot: async (Username) => void (await run(idp.send(new ForgotPasswordCommand({ ClientId: client, Username })))),
    reset: async (Username, ConfirmationCode, Password) => void (await run(idp.send(new ConfirmForgotPasswordCommand({ ClientId: client, Username, ConfirmationCode, Password })))),
    remove: async (Username) => void (await run(idp.send(new AdminDeleteUserCommand({ UserPoolId: pool, Username }))).catch((e) => { if (!(e instanceof Problem)) throw e; })),
  };
}

/** The GitHub App and the Google client, set up by hand after the first deployment. Asked again every five minutes. */
export function ssmSecrets(): App['secrets'] {
  const ssm = new SSMClient({});
  const names = { github: process.env.GITHUB_PARAMETER!, google: process.env.GOOGLE_PARAMETER! };
  let kept: { until: number; value: Promise<Secrets> } | undefined;
  return () => {
    if (!kept || kept.until < Date.now()) {
      const value = ssm.send(new GetParametersCommand({ Names: Object.values(names), WithDecryption: true })).then(({ Parameters = [] }) => {
        const read = (name: string) => {
          const text = Parameters.find((p) => p.Name === name)?.Value;
          return text ? JSON.parse(text) : undefined;
        };
        return { github: read(names.github), google: read(names.google) } as Secrets;
      });
      kept = { until: Date.now() + 5 * 60_000, value };
      value.catch(() => (kept = undefined));
    }
    return kept.value;
  };
}

export function realApp(): App {
  const sqs = new SQSClient({});
  return {
    site: process.env.SITE!,
    originKey: process.env.ORIGIN_KEY,
    showcase: process.env.SHOWCASE!,
    table: dynamo(process.env.TABLE!),
    files: bucket(process.env.BUCKET!),
    passwords: cognito(process.env.USER_POOL!, process.env.USER_POOL_CLIENT!),
    secrets: ssmSecrets(),
    draw: async (job) => void (await sqs.send(new SendMessageCommand({ QueueUrl: process.env.QUEUE!, MessageBody: JSON.stringify(job) }))),
    fetch,
  };
}
