import { piece } from '../server/connector.js'
import { blobShelf } from '../server/shelf.js'

export default { fetch: (request: Request) => piece(request, blobShelf) }
