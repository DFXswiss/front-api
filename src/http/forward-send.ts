import { ClientRequest } from 'http';

// Node renders the head of an outgoing request on its first write() or end(),
// for a piped body inside a stream event of the client's request. An exception
// there becomes the 'error' event of the outgoing request, so it is handled
// like every other failure of that one forward.
export function containSend(p: ClientRequest): void {
  const contain =
    <A extends unknown[], R>(send: (...args: A) => R, refused: R) =>
    (...args: A): R => {
      try {
        return send(...args);
      } catch (err) {
        p.destroy(err as Error);
        return refused;
      }
    };
  p.write = contain(p.write.bind(p) as (...args: unknown[]) => boolean, false);
  p.end = contain(p.end.bind(p) as (...args: unknown[]) => ClientRequest, p);
}
