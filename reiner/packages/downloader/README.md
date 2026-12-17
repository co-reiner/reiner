# @co-reiner/downloader

The download tool of [Reiner](https://github.com/co-reiner/reiner): the model in your browser harness can
save a file from a URL (an exported article, a generated report) into your project folder. You are asked
before every download, and the question shows what is sent: the whole address with its query, and each
header with its value (only the start of a sign-in header such as `Authorization`). A redirect to another site is not followed; the model has to ask again for that
address, and you are asked again.

Install [`@co-reiner/reiner`](https://www.npmjs.com/package/@co-reiner/reiner) instead; it will bring this
package with it. Setup, configuration, warnings and the licence are in its README.
