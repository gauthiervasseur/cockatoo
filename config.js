// Cockatoo settings. Posts are stored in posts.json in this GitHub repository.
window.COCKATOO = {
  owner: 'gauthiervasseur',
  repo: 'cockatoo',
  branch: 'main',
  path: 'posts.json',

  // Instant delivery through ntfy.sh (free, no account). GitHub Pages takes about
  // a minute to publish a new posts.json; ntfy shows the post right away meanwhile.
  // Set to '' to turn it off.
  ntfyTopic: 'cockatoo-cfd97a460287272d',

  pollSeconds: 15, // how often readers check posts.json
};
