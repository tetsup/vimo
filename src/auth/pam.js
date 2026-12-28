export class PamAuthenticator {
  constructor(service = process.env.PAM_SERVICE ?? 'login') {
    this.service = service;
  }

  async authenticate(username, password, remoteHost) {
    const { default: pam } = await import('@hoobs/pam');
    return new Promise((resolve) => {
      pam.authenticate(username, password, (error) => resolve(!error), {
        serviceName: this.service,
        remoteHost,
      });
    });
  }
}
