import { connector } from '../server/connector.js'
import { blobShelf } from '../server/shelf.js'

export default { fetch: (request: Request) => connector(request, blobShelf) }
