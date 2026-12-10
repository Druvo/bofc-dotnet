using System.Net;
using BofcBackend.Api.Common;
using BofcBackend.Api.Common.Constants;
using BofcBackend.Api.Domain.Constants;
using BofcBackend.Api.Features.MiniGame.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BofcBackend.Api.Features.MiniGame;

/// <summary>The dashboard's Keepy-Uppy mini game. Any signed-in player (the fallback policy)
/// can submit their own runs and read the leaderboard.</summary>
[ApiController]
[Route("mini-game")]
public class GameScoreController(GameScoreService service) : ControllerBase
{
    /// <summary>A one-use session for the next run; a score is only saved for a run played under one.</summary>
    [HttpPost("sessions")]
    public async Task<IActionResult> StartSession()
    {
        var session = await service.StartSessionAsync();
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.CreateOk, session);
    }

    /// <summary>Admin moderation: remove the score the leaderboard shows for a player (their best run).</summary>
    [HttpDelete("scores/players/{playerId:long}")]
    [Authorize(Roles = PlayerRoleNames.AdminOrSuperAdmin)]
    public async Task<IActionResult> DeletePlayerScores(long playerId)
    {
        var removed = await service.DeletePlayerScoresAsync(playerId);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.DeleteOk, new { removed });
    }

    /// <summary>Admin: high-score runs waiting for review.</summary>
    [HttpGet("reviews")]
    [Authorize(Roles = PlayerRoleNames.AdminOrSuperAdmin)]
    public async Task<IActionResult> GetPendingReviews()
    {
        var reviews = await service.GetPendingReviewsAsync();
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.FetchOk, reviews);
    }

    [HttpPost("reviews/{scoreId:long}/approve")]
    [Authorize(Roles = PlayerRoleNames.AdminOrSuperAdmin)]
    public async Task<IActionResult> Approve(long scoreId)
    {
        await service.ApproveAsync(scoreId);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.UpdateOk, new { scoreId });
    }

    [HttpDelete("reviews/{scoreId:long}")]
    [Authorize(Roles = PlayerRoleNames.AdminOrSuperAdmin)]
    public async Task<IActionResult> Reject(long scoreId)
    {
        await service.RejectAsync(scoreId);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.DeleteOk, new { scoreId });
    }

    [HttpPost("scores")]
    public async Task<IActionResult> Submit([FromBody] SubmitGameScoreRequest request)
    {
        var result = await service.SubmitAsync(request);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.CreateOk, result);
    }

    [HttpGet("leaderboard")]
    public async Task<IActionResult> GetLeaderboard([FromQuery] string? period)
    {
        var board = await service.GetLeaderboardAsync(period);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.FetchOk, board);
    }
}
