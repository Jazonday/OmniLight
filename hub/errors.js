// Erreur renvoyée telle quelle à l'interface, avec son code HTTP.
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
