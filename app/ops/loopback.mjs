import { randomInt } from 'node:crypto'
import { once } from 'node:events'

// Windows can allocate a port that Fetch refuses (for example 10080).
// Use an ordinary high loopback port for disposable test instances only.
export async function listenTestServer(server) {
  for(let i=0;i<16;i++){
    try {
      server.listen(randomInt(23000,44500),'127.0.0.1')
      await once(server,'listening')
      return
    }catch(error) {
      if(error.code!=='EADDRINUSE'&&error.code!=='EACCES')throw error
    }
  }
  throw Error('未找到可用的回环测试端口')
}
